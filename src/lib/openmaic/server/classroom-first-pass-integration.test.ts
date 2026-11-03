import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { teachingBlueprintToOutlines } from '@/lib/course-design/teaching-blueprint';
import type { TeachingBlueprint } from '@/lib/session/types';
import { TEACHING_BLUEPRINT_COMPILED_BRIEF_VERSION } from '../generation/teaching-contract-version';
import { REFERENCE_LECTURE_TYPOGRAPHY } from '../generation/slide-presentation-typography';
import type { GeneratedSlideContent, SceneOutline } from '../types/generation';
import type { Scene } from '../types/stage';
import { MANUSCRIPT_VISUAL_ACTION_VERSION, REASONING_MANUSCRIPT_VISUAL_ACTION_VERSION, DEMONSTRATION_MANUSCRIPT_VISUAL_ACTION_VERSION, TEACHING_ANIMATION_VISUAL_ACTION_VERSION, TEACHING_HTML_ANIMATION_VISUAL_ACTION_VERSION, TEACHING_AUTHORED_ANIMATION_VISUAL_ACTION_VERSION, TEACHING_DESIGNED_ANIMATION_VISUAL_ACTION_VERSION } from '../generation/manuscript-visual-actions';
import { SEMANTIC_PAGE_CAPACITY_VERSION, type SemanticPageCapacityAssessment } from '../generation/semantic-page-capacity';
import type { SlideSpatialBudget } from '../generation/slide-spatial-types';
import type { CourseEvidenceSnapshot } from '@/lib/textbook/course-evidence-types';
import type { FigureSequenceContract } from '@/lib/textbook/course-visual-binding';
import type { SlidePresentationItem } from '@openmaic/dsl';
import { DEFAULT_PBL_COURSE_CONFIG } from '@/lib/pbl-course-config';
import * as sourceGrounding from '../generation/source-grounding';
import { restoreSourceContentCheckpoint, type SourceContentRecoveryCheckpoint } from '@/lib/course-generation/source-content-acceptance';
import { hasCompleteGenerationOutlineCoverage, resolveGenerationOutlineSelection } from '@/lib/course-generation/generation-scope';

const mocks = vi.hoisted(() => ({
  ai: vi.fn(),
  resolve: vi.fn(),
  prepare: vi.fn(),
  sketch: vi.fn(),
  persist: vi.fn(),
  review: vi.fn(),
  layout: vi.fn(),
  density: vi.fn(),
  coverage: vi.fn(),
  createAiCall: vi.fn(),
  compiledContinuation: vi.fn(),
  contentFailure: vi.fn(),
  replan: vi.fn(),
  narrationInput: vi.fn(),
  insertionInput: vi.fn(),
  contentInput: vi.fn(),
  capacityAssessment: vi.fn(),
  callContext: vi.fn(),
}));
// Default authoring remains the real native generator. A legacy/explicit-flow
// compiler output can be supplied only by the continuation integration case.
vi.mock('../generation/scene-generator', async (original) => {
  const actual = await original<typeof import('../generation/scene-generator')>();
  return { ...actual, generateSceneContent: async (...args: Parameters<typeof actual.generateSceneContent>) => {
    mocks.contentInput(args[0], args[2]);
    const failure = mocks.contentFailure(args[0]);
    if (failure) { args[2]?.onFailure?.(failure); return null; }
    const generated = await actual.generateSceneContent(...args);
    return generated ? mocks.compiledContinuation(generated, args[0]) ?? generated : generated;
  } };
});
vi.mock('../generation/section-capacity-replanner', async (original) => {
  const actual = await original<typeof import('../generation/section-capacity-replanner')>();
  return { ...actual, replanMeasuredTeachingSection: mocks.replan };
});
vi.mock('../generation/semantic-page-capacity', async (original) => {
  const actual = await original<typeof import('../generation/semantic-page-capacity')>();
  return { ...actual, evaluateSemanticPageCapacity: (...args: Parameters<typeof actual.evaluateSemanticPageCapacity>) =>
    mocks.capacityAssessment(args[0]) ?? actual.evaluateSemanticPageCapacity(...args) };
});
vi.mock('./resolve-model', () => ({ resolveModel: mocks.resolve }));
vi.mock('./course-generation-ai-call', () => ({
  createCourseGenerationAiCall: (options: unknown) => mocks.createAiCall(options),
  withCourseGenerationAiCallContext: (aiCall: unknown, context: unknown) => mocks.callContext(aiCall, context) ?? aiCall,
}));
vi.mock('./classroom-media-readiness', () => ({ assertRequestedClassroomMediaProviders: () => {} }));
vi.mock('./classroom-media-generation', () => ({ resolveServerTtsTimingSelection: () => ({ providerId: 'qwen-tts', modelId: 'qwen3-tts-flash', voiceId: 'Serena', language: 'zh-CN', speed: 1 }) }));
vi.mock('./classroom-storage', () => ({ persistClassroom: mocks.persist }));
vi.mock('./provider-config', async (original) => ({ ...await original<typeof import('./provider-config')>(), getClassroomSceneConcurrency: () => 1 }));
vi.mock('../generation/slide-spatial-plan', () => ({ prepareCourseSlideSpatialPlans: mocks.prepare, getSlideSpatialSketch: mocks.sketch }));
vi.mock('../generation/slide-layout-audit', () => ({
  auditAndRepairSlideOnce: mocks.review,
  auditSlideLayout: mocks.layout,
  auditSlideDensity: mocks.density,
  slideKnowledgeCoverage: mocks.coverage,
}));
vi.mock('../generation/teaching-narration', async (original) => ({
  ...await original<typeof import('../generation/teaching-narration')>(),
  generateTeachingSourceNarrationInsertions: async (...args: Parameters<typeof import('../generation/teaching-narration').generateTeachingSourceNarrationInsertions>) => {
    mocks.insertionInput(args[0]);
    const actual = await original<typeof import('../generation/teaching-narration')>();
    return actual.generateTeachingSourceNarrationInsertions(...args);
  },
  generateTeachingNarration: async ({ outline: saved, aiCall }: {
    outline: SceneOutline;
    aiCall: (system: string, user: string) => Promise<string>;
  }) => {
    const raw = JSON.parse(await aiCall('Independent teaching narration', JSON.stringify(saved.teachingBrief))) as Array<{ type: string; content: string }>;
    return {
      pageId: saved.id,
      segments: raw.filter((item) => item.type === 'text').map((item, index) => ({
        id: `${saved.id}:speech-${index + 1}`, pageId: saved.id,
        text: item.content, semanticIds: [`${saved.id}:teaching`],
      })),
    };
  },
  generateTeachingSectionNarration: async (input: {
    sectionId: string;
    pages: Array<{ outline: SceneOutline; content: unknown }>;
    aiCall: (system: string, user: string) => Promise<string>;
  }) => {
    mocks.narrationInput(input);
    const { sectionId, pages, aiCall } = input;
    const raw = JSON.parse(await aiCall('Section teaching narration', JSON.stringify(pages))) as Array<{ type: string; content: string }>;
    return { sectionId, pages: pages.map(({ outline: saved }) => ({
      pageId: saved.id,
      segments: raw.filter((item) => item.type === 'text').map((item, index) => ({
        id: `${saved.id}:speech-${index + 1}`, pageId: saved.id,
        text: item.content, semanticIds: [`${saved.id}:teaching`],
      })),
    })) };
  },
}));

import { closeSpatialMeasurementBrowser } from '../generation/slide-spatial-measurement';
afterAll(async () => { await closeSpatialMeasurementBrowser(); });

import { generateClassroom, resolveManuscriptVisualActionVersion, type GenerateClassroomOptions, type NativeRenderRepairCheckpoint } from './classroom-generation';
import type { CourseGenerationAiCallContext } from './course-generation-ai-call';
import type { AICallFn } from '../generation/pipeline-types';
import { restoreAuthoringResponse, type AuthoringResponseCheckpoint } from '@/lib/course-generation/authoring-checkpoints';
import { fingerprintGenerationValue, fingerprintSceneOutline, restoreSceneCheckpoint, restoreSceneStageCheckpoint, type PageCheckpointSnapshot, type SceneStageCheckpointSnapshot } from '@/lib/course-generation/page-checkpoints';
import { TEACHING_ENHANCEMENT_VERSION } from '../generation/teaching-enhancement';
import { COURSE_GENERATION_POLICY_VERSION } from '../generation/course-generation-policy';
import { COURSE_FIRST_PASS_CONTRACT_VERSION } from '@/lib/course-generation/first-pass-policy';

const teachingPlan = {
  purpose: '理解证据与结论的关系', priorKnowledge: '学生知道资料可被引用',
  learnerQuestion: '如何区分表达与事实', newContent: '独立证据支持结论',
  reasoningSteps: ['辨识主张', '追溯来源', '按证据范围判断'],
  visibleContent: ['首遍证据'], narrationFocus: ['解释为何需要独立来源'],
  takeaway: '表达流畅不能证明事实成立',
  taskConnection: { mode: 'none' as const, rationale: '独立核验案例更直接，不需要连接最终任务。' },
};
const sharedContext = {
  learningPurpose: '判断一个结论能否由证据支持', caseId: 'evidence-check',
  caseFacts: ['学生核对一个具体事实说法'], fixedWording: ['表达流畅不能证明事实成立'],
  stableTerms: ['事实说法', '独立来源'], conceptBoundaries: ['同源转载不能提供多份独立证据'],
};

const spatialBudget: SlideSpatialBudget = {
  schemaVersion: 1, canvas: { width: 1000, height: 562.5 }, safeBody: { x: 60, y: 145, width: 880, height: 335 },
  title: { text: '保存的空间方案', bounds: { x: 60, y: 8, width: 880, height: 128 }, fontSize: 32, lineHeight: 1.5, measuredHeight: 68, maxLines: 2 },
  reserveRatio: 0.1, regions: [], occupied: [], remaining: [], conflicts: [], connectors: [], measurement: 'browser-renderer-fonts-v1',
};
const outline: SceneOutline = {
  id: 'saved-page--spatial-1', type: 'slide', title: '保存的空间方案', description: '解释两个概念', keyPoints: ['证据'], order: 0,
  targetDurationSec: 31, estimatedDuration: 31, spatialParentId: 'saved-page', spatialBudget,
};
const content = { elements: [
  { id: 'a', type: 'text', left: 60, top: 160, width: 400, height: 100, content: '<p style="font-size:24px">首遍证据</p>' },
  { id: 'b', type: 'text', left: 60, top: 170, width: 400, height: 100, content: '<p style="font-size:24px">有意保留首遍坐标</p>' },
] };
const authoredContent = { background: { type: 'solid', color: '#ffffff' }, elements: [
  { id: 'native-title', type: 'text', left: 60, top: 45, width: 880, height: 56, content: '<p style="font-size:28px;font-weight:700;color:#1e3a8a">证据如何支持结论</p>' },
  { id: 'native-subtitle', type: 'text', left: 60, top: 110, width: 880, height: 48, content: '<p style="font-size:18px;color:#64748b">先判断来源，再解释证据与结论的关系。</p>' },
  { id: 'native-panel', type: 'shape', left: 60, top: 175, width: 880, height: 230, viewBox: [100, 100], path: 'M 0 0 L 100 0 L 100 100 L 0 100 Z', fill: '#eff6ff' },
  { id: 'native-evidence', type: 'text', left: 80, top: 195, width: 840, height: 80, content: '<p style="font-size:22px;color:#334155"><strong style="color:#1e3a8a">首遍证据：</strong>独立来源能够支持事实判断。</p>' },
  { id: 'native-explanation', type: 'text', left: 80, top: 285, width: 840, height: 80, content: '<p style="font-size:22px;color:#334155">保留首遍编译后的内容，<strong>同源转载</strong>不能当作多个独立来源。</p>' },
] };
const narration = [{ type: 'text', content: '短讲稿。' }, { type: 'action', name: 'wb_draw_latex', params: { latex: '\\frac{x}{', x: 20, y: 20, width: 100, height: 50 } }];
const input = { requirement: '从保存的大纲继续生成', agentMode: 'default' as const, enableImageGeneration: false, enableVideoGeneration: false, enableTTS: false };

function capacityPage(id: string, section = 'capacity-section'): SceneOutline {
  return { ...outline, id, spatialParentId: undefined, spatialBudget: undefined, lectureSectionId: section,
    generationPurpose: 'knowledge-teaching', knowledgePointIds: ['evidence'],
    plannedTiming: { role: 'teaching', narrationSec: 31, learnerActivitySec: 0, transitionSec: 0 },
    teachingBrief: { schemaVersion: 1, designVersion: TEACHING_ENHANCEMENT_VERSION, sharedContext, teachingPlan,
      explanation: '独立证据支持结论。', examples: [], conditions: [], evidence: [], assessmentFocus: '判断事实。' } };
}

// These cases verify orchestration after a measured result. Renderer/font
// measurement is exercised by the semantic-capacity and preflight suites.
function measuredCapacitySnapshot(page: SceneOutline): SemanticPageCapacityAssessment {
  const overloaded = page.keyPoints.length > 5;
  return { schemaVersion: 1, planningVersion: SEMANTIC_PAGE_CAPACITY_VERSION,
    outlineId: page.id, sourcePageId: page.spatialParentId ?? page.id,
    decision: overloaded ? 'page-overflow' : 'fits',
    reason: overloaded ? '实测完整展示内容超出单页容量' : '实测展示内容可完整容纳',
    measurementMode: 'provided-measure-v1', groups: [], layouts: [] };
}

function capacityStageStore() {
  const stages = new Map<string, SceneStageCheckpointSnapshot>();
  const writes: Array<{ id: string; stage: SceneStageCheckpointSnapshot['stage'] }> = [];
  return { stages, writes, callbacks: {
    onSceneStageCompleted: (page: SceneOutline, stage: SceneStageCheckpointSnapshot['stage'], payload: unknown,
      modelFingerprint: string, inputFingerprint?: string) => {
      writes.push({ id: page.id, stage });
      stages.set(`${page.id}:${stage}`, JSON.parse(JSON.stringify({ schemaVersion: 1, pageKey: page.id, stage,
        outlineFingerprint: fingerprintSceneOutline(page), payload, modelFingerprint, inputFingerprint })));
    },
    loadSceneStageCheckpoint: (page: SceneOutline, stage: SceneStageCheckpointSnapshot['stage'],
      modelFingerprint: string, inputFingerprint?: string) => restoreSceneStageCheckpoint({ outline: page, stage,
      modelFingerprint, inputFingerprint, checkpoint: stages.get(`${page.id}:${stage}`) }),
  } };
}

const sourceLabels = ['先让学生熟悉生成式AI的应用场景', '根据学生的认知能力调整项目任务的复杂程度', '在实践的同时引入道德伦理思考'];
function sourceFixture() {
  const page = capacityPage('source-page', 'source-section');
  page.keyPoints = [...sourceLabels];
  page.teachingBrief = { ...page.teachingBrief!, teachingPlan: { ...teachingPlan, visibleContent: [...sourceLabels], presentationContent: ['首遍证据'] } };
  const sourceEvidence: CourseEvidenceSnapshot = {
    schemaVersion: 2, version: 1, fingerprint: 'original-book-source', createdAt: '2026-09-30T00:00:00Z',
    retrievalMode: 'lexical-degraded', selections: [{ revisionId: 'book-revision', primary: true, sectionIds: [] }],
    items: [{ id: 'original-evidence', kind: 'source-block', title: '生成式AI教学建议', content: sourceLabels.join('。'),
      source: { textbookId: 'book', textbookTitle: '采用的原始教材', revisionId: 'book-revision', revisionVersion: 1,
        sectionPath: ['生成式AI教学建议'], quote: sourceLabels.join('。') } }], mappings: [], warnings: [],
  };
  const contracts: FigureSequenceContract[] = [{ resourceId: 'original-source-list', required: true,
    knowledgePointIds: ['evidence'], orderedSteps: sourceLabels.map((label, index) => ({ order: index + 1, label })),
    sequenceSemantics: 'enumerated-items', scope: 'knowledge-point' }];
  return { page, sourceOptions: { sourceEvidence, sourceKnowledgePoints: [{ id: 'evidence', evidenceItemIds: ['original-evidence'] }],
    sourceSequenceContracts: contracts } };
}

function completedPageStore() {
  const pages = new Map<string, PageCheckpointSnapshot>();
  return { pages, callbacks: {
    onSceneCompleted: (page: SceneOutline, scene: Scene, _index: number, modelFingerprint: string, inputFingerprint?: string) => {
      pages.set(page.id, structuredClone({ pageKey: page.id, outlineFingerprint: fingerprintSceneOutline(page), scene, modelFingerprint, inputFingerprint }));
    },
    loadSceneCheckpoint: (page: SceneOutline, _index: number, stageId: string, modelFingerprint: string, inputFingerprint?: string) =>
      restoreSceneCheckpoint(page, pages.get(page.id), stageId, modelFingerprint, inputFingerprint),
  } };
}

function sourceCheckpointStore() {
  const checkpoints = new Map<string, SourceContentRecoveryCheckpoint>();
  return { checkpoints, callbacks: {
    loadSourceContentCheckpoint: (sectionId: string, sourceFingerprint: string, inputFingerprint: string, modelFingerprint: string) =>
      restoreSourceContentCheckpoint(checkpoints.get(sectionId), { sectionId, sourceFingerprint, inputFingerprint, modelFingerprint }),
    onSourceContentCheckpoint: (checkpoint: SourceContentRecoveryCheckpoint) => { checkpoints.set(checkpoint.sectionId, structuredClone(checkpoint)); },
  } };
}

function restoredNativeResponse(items: SlidePresentationItem[]) {
  return { elements: [{ id: 'native-title', type: 'text', left: 50, top: 50, width: 900,
    height: 60, content: '<p style="font-size:30px;color:#1e3a8a;font-weight:700">生成式AI教学建议</p>' },
  ...items.map((item, index) => ({ id: `native-${item.id}`, type: 'text', left: 50,
    top: 140 + index * 105, width: 900, height: 85,
    sourceContentIds: item.sourceContentIds,
    content: `<p style="font-size:18px;color:#334155">${item.label ? `<strong>${item.label}：</strong>` : ''}${item.text}</p>` }))] };
}

function restoredNativeFixture() {
  const fixture = sourceFixture();
  const page = { ...fixture.page, id: 'visual-source-page', lectureSectionId: 'visual-source-section',
    teachingBrief: { ...fixture.page.teachingBrief!, teachingPlan: {
      ...fixture.page.teachingBrief!.teachingPlan!, presentationContent: [...sourceLabels],
      presentationTypography: REFERENCE_LECTURE_TYPOGRAPHY,
    } } };
  const items = [
    { id: 'scenarios', sourceContentIds: ['adopted-content-1'], sourceEvidenceIds: ['original-evidence'], label: '认识应用', text: '先熟悉生成式AI的应用场景' },
    { id: 'complexity', sourceContentIds: ['adopted-content-2'], sourceEvidenceIds: ['original-evidence'], label: '调整任务', text: '按学生认知能力调整项目任务复杂度' },
    { id: 'ethics', sourceContentIds: ['adopted-content-3'], sourceEvidenceIds: ['original-evidence'], label: '融入伦理', text: '在实践中引入道德伦理思考' },
  ];
  const spoken = `我们先从具体应用入手。${sourceLabels.join('；')}。任务复杂度的选择依据是学生的认知能力。`;
  const modelResponse = (system: string) => {
    if (system.includes('PPT_RESTORED_NATIVE_4615')) return JSON.stringify(restoredNativeResponse(items));
    if (system.includes('PPT_VISUAL_REVIEW_V1') || system.includes('# Slide Content Generator')) {
      throw new Error('Visual pages must use one content request without review or reauthoring');
    }
    return JSON.stringify([{ type: 'text', content: spoken }]);
  };
  return { page, items, spoken, modelResponse, sourceOptions: fixture.sourceOptions };
}

/** Real fingerprint guards allow several independent raw drafts in one stage. */
function visualRawCheckpointStore() {
  const raw = new Map<string, AuthoringResponseCheckpoint>();
  const writes: Parameters<NonNullable<GenerateClassroomOptions['onStageAuthoringResponse']>>[0][] = [];
  const validated = vi.fn();
  const callbacks: Pick<GenerateClassroomOptions,
    'onStageAuthoringResponse' | 'loadStageAuthoringResponse' | 'onStageAuthoringValidated'> = {
    onStageAuthoringResponse: (record) => {
      writes.push(structuredClone(record));
      raw.set(`${record.outline.id}:${record.stage}:${record.inputFingerprint}`, {
        schemaVersion: 1, pageKey: record.outline.id, stage: record.stage,
        outlineFingerprint: fingerprintSceneOutline(record.outline), modelFingerprint: record.modelFingerprint,
        inputFingerprint: record.inputFingerprint, source: record.source, text: record.text, complete: record.complete,
        systemCharacters: record.system.length, promptCharacters: record.prompt.length,
      });
    },
    loadStageAuthoringResponse: (outline, stage, modelFingerprint, inputFingerprint) => restoreAuthoringResponse({
      outline, stage, modelFingerprint, inputFingerprint,
      checkpoint: raw.get(`${outline.id}:${stage}:${inputFingerprint}`),
    }),
    onStageAuthoringValidated: validated,
  };
  return { raw, writes, validated, callbacks };
}



describe('classroom first-pass orchestration and checkpoint integration', () => {
  it('pins demonstration checkpoints only for explicitly new demonstration jobs', () => {
    expect(resolveManuscriptVisualActionVersion({})).toBe(MANUSCRIPT_VISUAL_ACTION_VERSION);
    expect(resolveManuscriptVisualActionVersion({ whiteboardTeachingPolicy: 'reasoning-board-v1' }))
      .toBe(REASONING_MANUSCRIPT_VISUAL_ACTION_VERSION);
    expect(resolveManuscriptVisualActionVersion({ whiteboardTeachingPolicy: 'reasoning-board-v1',
      whiteboardDemonstrationPolicy: 'demonstration-board-v1' })).toBe(DEMONSTRATION_MANUSCRIPT_VISUAL_ACTION_VERSION);
  });
  it('keeps every saved animation policy on its own action checkpoint version', () => {
    const versions = [
      ['teaching-animation-v1', TEACHING_ANIMATION_VISUAL_ACTION_VERSION],
      ['teaching-animation-v2', TEACHING_HTML_ANIMATION_VISUAL_ACTION_VERSION],
      ['teaching-animation-v3', TEACHING_AUTHORED_ANIMATION_VISUAL_ACTION_VERSION],
      ['teaching-animation-v4', TEACHING_DESIGNED_ANIMATION_VISUAL_ACTION_VERSION],
    ] as const;
    for (const [teachingAnimationPolicy, version] of versions) {
      expect(resolveManuscriptVisualActionVersion({ teachingAnimationPolicy,
        whiteboardTeachingPolicy: 'reasoning-board-v1', whiteboardDemonstrationPolicy: 'demonstration-board-v1' })).toBe(version);
    }
    expect(new Set(versions.map(([, version]) => version)).size).toBe(versions.length);
  });
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.ai.mockReset();
    mocks.compiledContinuation.mockReset();
    mocks.contentFailure.mockReset();
    mocks.capacityAssessment.mockReset();
    mocks.replan.mockReset();
    mocks.createAiCall.mockReset().mockImplementation(() => mocks.ai);
    mocks.callContext.mockReset();
    mocks.resolve.mockResolvedValue({ model: {}, modelInfo: { capabilities: { vision: true }, outputWindow: 12000 }, modelString: 'test-model', providerId: 'openai', apiKey: 'test' });
    mocks.prepare.mockRejectedValue(new Error('Saved outlines must never be prepared again'));
    mocks.sketch.mockResolvedValue('data:image/png;base64,c3BhdGlhbA==');
    mocks.review.mockImplementation(async ({ content }: { content: unknown }) => ({
      content,
      initialAudit: { status: 'checked', issues: [] },
      finalAudit: { status: 'checked', issues: [] },
      repairAttempted: false,
      adopted: 'first-draft',
      initialKnowledgeCoverage: 1,
      finalKnowledgeCoverage: 1,
      initialDensityIssues: [],
      finalDensityIssues: [],
      initialVisibleTextCharacters: 200,
      finalVisibleTextCharacters: 200,
      initialVerticalSpan: 380,
      finalVerticalSpan: 380,
      initialContentAreaUtilization: 0.95,
      finalContentAreaUtilization: 0.95,
      initialMaxBlankBand: 20,
      finalMaxBlankBand: 20,
      initialHasDeepBlueTitle: true,
      finalHasDeepBlueTitle: true,
      initialHasSubtitle: true,
      finalHasSubtitle: true,
      semanticStructureRequired: false,
      initialSemanticStructures: [],
      finalSemanticStructures: [],
      initialPaletteDeviationCount: 0,
      finalPaletteDeviationCount: 0,
    }));
    mocks.layout.mockReset().mockResolvedValue({ status: 'checked', issues: [] });
    mocks.density.mockReturnValue({
      issues: [],
      visibleTextCharacters: 20,
      verticalSpan: 200,
      underrepresentedKeyPoints: [],
      contentAreaUtilization: 0.95,
      maxBlankBand: 20,
      hasDeepBlueTitle: true,
      hasSubtitle: true,
      semanticStructureRequired: false,
      semanticStructures: [],
      semanticStructureSatisfied: true,
      paletteDeviationCount: 0,
      elementCount: 2,
      semanticElementCount: 0,
    });
    mocks.coverage.mockReturnValue(1);
    mocks.persist.mockImplementation(async (value: { id: string }) => ({ id: value.id, createdAt: '2026-09-14T00:00:00Z' }));
  });

  // The first case includes cold Chromium/font measurement before authoring.
  // Let it finish before the next case resets the shared provider mocks.
  it.each([false, true])('persists the original before one section render patch and resumes without more authoring (failure=%s)', async (failure) => {
    const { page, sourceOptions } = sourceFixture();
    page.teachingBrief!.pptPlanningVersion = 'joint-native-pages-4615-v1';
    page.teachingBrief!.manuscript = { sectionId: 'source-section', segmentIds: ['speech'] };
    const next = { ...structuredClone(page), id: 'second-page', order: 1 };
    const manuscripts = [{ sectionId: 'source-section', segments: [{ id: 'speech', text: '完整原始口播不因版式改变。' }] }];
    const stages = capacityStageStore(), checkpoints = new Map<string, NativeRenderRepairCheckpoint>();
    const writes: NativeRenderRepairCheckpoint[] = [];
    let patchCalls = 0;
    mocks.layout.mockImplementation(async (slide: GeneratedSlideContent, id: string) => {
      const element = slide.elements.find((item) => item.type === 'text' && item.content.includes('同源转载'))!;
      const findings = element.top === 300 ? [] : [{ id: `render:${id}:box-overflow:${element.id}`,
        elementId: element.id, title: '文字超出容器', evidence: '实际文字行超过容器边界' }];
      return { status: 'checked', method: 'openmaic-renderer-chromium-v1', findings,
        issues: findings.map((item) => `${item.title}：${item.evidence}（${item.elementId}）`) };
    });
    mocks.ai.mockImplementation(async (system: string, prompt: string) => {
      if (system.includes('你只修复已生成 PPT')) {
        patchCalls++;
        expect(stages.stages.get(`${page.id}:content`)).toBeDefined();
        expect(checkpoints.get('source-section')?.status).toBe('claimed');
        if (failure) throw new Error('patch provider unavailable');
        const request = JSON.parse(prompt.split('\n\n已确认的实际口播')[0]!);
        const target = request.content.elements.find((item: { type: string; content?: string }) => item.type === 'text' && item.content?.includes('同源转载'));
        return JSON.stringify({ baseFingerprint: request.baseFingerprint, edits: [{ elementId: target.id, top: 300 }] });
      }
      if (system.includes('MANUSCRIPT_VISUAL_ACTIONS_V3')) {
        const request = JSON.parse(prompt);
        return JSON.stringify({ pageId: request.pageId, cues: [] });
      }
      return JSON.stringify(authoredContent);
    });
    const options: GenerateClassroomOptions = { preparedOutlines: failure ? [page] : [page, next], ...sourceOptions,
      teachingManuscripts: manuscripts, ...stages.callbacks,
      loadNativeRenderRepairCheckpoint: (sectionId) => checkpoints.get(sectionId) ?? null,
      onNativeRenderRepairCheckpoint: (checkpoint) => {
        writes.push(structuredClone(checkpoint)); checkpoints.set(checkpoint.sectionId, structuredClone(checkpoint));
      },
    };
    if (failure) await expect(generateClassroom(input, options)).rejects.toThrow('patch provider unavailable');
    else {
      const result = await generateClassroom(input, options);
      expect(result.scenes).toHaveLength(2);
      expect(writes.map((checkpoint) => checkpoint.status)).toEqual(['claimed', 'completed']);
      expect(writes[1]!.result?.adopted).toBe('patch');
      expect(result.scenes[0]!.actions?.filter((action) => action.type === 'speech').map((action) => action.text))
        .toEqual(['完整原始口播不因版式改变。']);
    }
    expect(patchCalls).toBe(1);
    const contentRequests = mocks.ai.mock.calls.filter(([system]) => !system.includes('MANUSCRIPT_VISUAL_ACTIONS_V3')).length;
    await generateClassroom(input, options);
    expect(patchCalls).toBe(1);
    expect(mocks.ai.mock.calls.filter(([system]) => !system.includes('MANUSCRIPT_VISUAL_ACTIONS_V3'))).toHaveLength(contentRequests);
  }, 30_000);

  it('persists progressive board contracts with the verbatim manuscript and restores without authoring', async () => {
    const { page, sourceOptions } = sourceFixture();
    page.teachingBrief!.manuscript = { sectionId: 'source-section', segmentIds: ['speech'] };
    const text = '前期分析开始。学习者分析关注已有知识。转入教学过程实施。';
    const manuscripts = [{ sectionId: 'source-section', segments: [{ id: 'speech', text }] }];
    const stages = capacityStageStore();
    mocks.ai.mockImplementation(async (system: string, prompt: string) => {
      if (!system.includes('MANUSCRIPT_VISUAL_ACTIONS_V3')) return JSON.stringify(authoredContent);
      const request = JSON.parse(prompt);
      return JSON.stringify({ pageId: request.pageId, cues: [], whiteboards: [{ title: '前期分析', steps: [
        { title: '学习者分析', content: '关注已有知识', speechId: 'speech', speechAnchor: { quote: '学习者分析' } },
      ], exit: { speechId: 'speech', speechAnchor: { quote: '转入教学过程实施' } } }] });
    });
    const options: GenerateClassroomOptions = { preparedOutlines: [page], ...sourceOptions,
      teachingManuscripts: manuscripts, ...stages.callbacks };
    const result = await generateClassroom(input, options);
    expect(result.scenes[0]!.actions?.filter((action) => action.type === 'speech').map((action) => ({ id: action.id, text: action.text })))
      .toEqual([{ id: 'speech', text }]);
    expect(result.scenes[0]!.teachingToolPlan?.[0].whiteboard?.steps[0].content).toBe('关注已有知识');
    expect(result.assetContext.outlines[0]!.teachingToolPlan).toEqual(result.scenes[0]!.teachingToolPlan);
    expect(stages.stages.get(`${page.id}:actions`)!.payload).toMatchObject({ teachingToolPlan: [expect.objectContaining({ tool: 'whiteboard' })] });
    const calls = mocks.ai.mock.calls.length;
    const restored = await generateClassroom(input, options);
    expect(mocks.ai).toHaveBeenCalledTimes(calls);
    expect(restored.scenes[0]!.teachingToolPlan).toEqual(result.scenes[0]!.teachingToolPlan);
    expect(restored.assetContext.outlines[0]!.teachingToolPlan).toEqual(result.assetContext.outlines[0]!.teachingToolPlan);
  });

  it.each([false, true])('orchestrates visual actions beside the verbatim teacher manuscript and restores them (video=%s)', async (video) => {
    const { page, sourceOptions } = sourceFixture();
    page.teachingBrief!.manuscript = { sectionId: 'source-section', segmentIds: ['speech-a', 'speech-b'] };
    const texts = ['教师修改后的讲解：条件成立时，才可以得到这个结论。', '这段解释保留  原始空格与“引号”，不由页面短句反向改写。'];
    const manuscripts = [{ sectionId: 'source-section', segments: texts.map((text, index) => ({
      id: index === 0 ? 'speech-a' : 'speech-b', text,
    })) }];
    const stages = capacityStageStore();
    mocks.ai.mockImplementation(async (system: string, prompt: string) => {
      if (!system.includes('MANUSCRIPT_VISUAL_ACTIONS_V3')) return JSON.stringify(authoredContent);
      const request = JSON.parse(prompt);
      expect(request.segments).toEqual(manuscripts[0]!.segments);
      const target = request.actualSlide.elements.find((element: { content?: string }) => element.content?.includes('独立来源'));
      return JSON.stringify({ pageId: page.id, cues: [{ speechId: 'speech-a', type: 'spotlight',
        target: { elementId: target.id }, speechAnchor: { quote: '条件成立时', occurrence: 0 } }] });
    });
    if (video) mocks.compiledContinuation.mockImplementation((generated: GeneratedSlideContent) => ({
      ...generated, elements: [...generated.elements, { id: 'saved-video', type: 'video',
        left: 60, top: 180, width: 360, height: 200, src: '/saved-video.mp4', rotate: 0 }],
    }));
    const result = await generateClassroom(input, { preparedOutlines: [page], ...sourceOptions,
      teachingManuscripts: manuscripts, ...stages.callbacks });
    expect(mocks.ai).toHaveBeenCalledTimes(2);
    expect(mocks.narrationInput).not.toHaveBeenCalled();
    expect(mocks.insertionInput).not.toHaveBeenCalled();
    expect(result.scenes[0]!.visualActionRevision).toBe(MANUSCRIPT_VISUAL_ACTION_VERSION);
    expect(result.scenes[0]!.actions).toContainEqual(expect.objectContaining({ type: 'spotlight', speechId: 'speech-a',
      speechAnchor: { quote: '条件成立时', occurrence: 0 } }));
    expect((result.scenes[0]!.actions ?? []).filter((action) => action.type === 'speech').map((action) => action.id))
      .toEqual(['speech-a', 'speech-b']);
    if (video) {
      const actions = result.scenes[0]!.actions!;
      expect(actions.findIndex((action) => action.type === 'play_video')).toBeGreaterThan(actions.findIndex((action) => action.id === 'speech-a'));
    }
    expect((result.scenes[0]!.actions ?? []).filter((action) => action.type === 'speech').map((action) => action.text)).toEqual(texts);
    expect((result.scenes[0]!.actions ?? []).filter((action) => action.type === 'play_video')).toHaveLength(video ? 1 : 0);
    mocks.ai.mockClear();
    const resumed = await generateClassroom(input, { preparedOutlines: [page], ...sourceOptions,
      teachingManuscripts: manuscripts, ...stages.callbacks });
    expect(mocks.ai).not.toHaveBeenCalled();
    expect(resumed.scenes[0]!.actions).toEqual(result.scenes[0]!.actions);
    expect((resumed.scenes[0]!.actions ?? []).filter((action) => action.type === 'speech').map((action) => action.text)).toEqual(texts);
  });

  it.each([false, true])('pins the submitted visual contract through checkpoint replay without changing saved speech (reasoning=%s)', async (reasoning) => {
    const { page, sourceOptions } = sourceFixture();
    page.teachingBrief!.manuscript = { sectionId: 'source-section', segmentIds: ['saved-speech'] };
    const text = '先核对条件，再依据相关记录判断结论。';
    const teachingManuscripts = [{ sectionId: 'source-section', segments: [{ id: 'saved-speech', text }] }];
    const stages = capacityStageStore();
    const pinnedInput = { ...input, ...(reasoning ? { whiteboardTeachingPolicy: 'reasoning-board-v1' as const } : {}) };
    const expectedVersion = reasoning ? REASONING_MANUSCRIPT_VISUAL_ACTION_VERSION : MANUSCRIPT_VISUAL_ACTION_VERSION;
    mocks.ai.mockImplementation(async (_system: string, prompt: string) => {
      let request: { segments?: unknown; actualSlide?: unknown };
      try { request = JSON.parse(prompt); } catch { return JSON.stringify(authoredContent); }
      return request.segments && request.actualSlide
        ? JSON.stringify({ pageId: page.id, cues: [], whiteboards: [] }) : JSON.stringify(authoredContent);
    });
    const options = { preparedOutlines: [page], ...sourceOptions, teachingManuscripts, ...stages.callbacks };
    const first = await generateClassroom(pinnedInput, options);
    expect(first.scenes[0]!.visualActionRevision).toBe(expectedVersion);
    expect(stages.stages.get(`${page.id}:actions`)!.payload).toMatchObject({ visualActionRevision: expectedVersion });
    const savedActions = structuredClone(first.scenes[0]!.actions);
    const savedFingerprint = stages.stages.get(`${page.id}:actions`)!.inputFingerprint;
    mocks.ai.mockClear();
    const resumed = await generateClassroom(pinnedInput, options);
    expect(mocks.ai).not.toHaveBeenCalled();
    expect(resumed.scenes[0]!.actions).toEqual(savedActions);
    expect(stages.stages.get(`${page.id}:actions`)!.inputFingerprint).toBe(savedFingerprint);
    expect(resumed.scenes[0]!.actions!.filter((action) => action.type === 'speech').map((action) => action.text)).toEqual([text]);
    expect(mocks.narrationInput).not.toHaveBeenCalled();
    expect(pinnedInput.whiteboardTeachingPolicy).toBe(reasoning ? 'reasoning-board-v1' : undefined);
  });

  it('persists one independent local board repair and replays both durable drafts without new model calls', async () => {
    const adapter = await vi.importActual<typeof import('./course-generation-ai-call')>('./course-generation-ai-call');
    const llm = await import('../ai/llm');
    mocks.createAiCall.mockImplementation(adapter.createCourseGenerationAiCall);
    mocks.callContext.mockImplementation(adapter.withCourseGenerationAiCallContext);
    const { page, sourceOptions } = sourceFixture();
    page.teachingBrief!.manuscript = { sectionId: 'source-section', segmentIds: ['saved-speech'] };
    const text = '先看学生的认知能力。再比较任务复杂程度。于是选择相应任务。解释结束返回PPT。';
    const teachingManuscripts = [{ sectionId: 'source-section', segments: [{ id: 'saved-speech', text }] }];
    const at = (quote: string) => ({ speechId: 'saved-speech', speechAnchor: { quote, occurrence: 0 } });
    const board = { title: '任务复杂度的选择', teaching: { question: '任务复杂度如何确定？', reason: '展开认知能力与任务选择的关系',
      representation: 'worked-example', sourceBasis: [sourceLabels[1]] }, reasoning: { objects: [
      { key: 'given', kind: 'text', role: 'condition', content: '学生的认知能力' },
      { key: 'change', kind: 'text', role: 'step', content: '比较任务复杂程度', dependsOn: ['given'] },
      { key: 'answer', kind: 'text', role: 'conclusion', content: sourceLabels[1], dependsOn: ['change'] },
    ] }, steps: [{ reveal: ['given'], ...at('先看学生的认知能力') }, { reveal: ['change'], ...at('再比较任务复杂程度') },
      { reveal: ['answer'], ...at('于是选择相应任务') }], exit: at('解释结束返回PPT') };
    const broken = structuredClone(board);
    broken.steps[1].speechAnchor.quote = '原讲稿中不存在的锚点';
    const initialResponse = JSON.stringify({ pageId: page.id, cues: [], whiteboards: [broken] });
    const repairedResponse = JSON.stringify({ pageId: page.id, repairs: [{ index: 0, board }] });
    const stream = vi.spyOn(llm, 'callStreamingLLMText').mockImplementation(async (request, source) => source === 'scene-actions'
      ? String(request.system).includes('LOCAL_WHITEBOARD_REPAIR') ? repairedResponse : initialResponse
      : JSON.stringify(authoredContent));
    const stages = capacityStageStore();
    const raws = visualRawCheckpointStore();
    const attempts = new Map<string, number>();
    const actionAttempts: string[] = [];
    const options: GenerateClassroomOptions = { preparedOutlines: [page], ...sourceOptions, teachingManuscripts,
      ...stages.callbacks, ...raws.callbacks,
      onSceneStageAttempt: (outline, stage, count, _model, fingerprint) => {
        attempts.set(`${outline.id}:${stage}:${fingerprint}`, count);
        if (stage === 'actions') actionAttempts.push(fingerprint!);
      },
      loadSceneStageAttemptCount: (outline, stage, _model, fingerprint) => attempts.get(`${outline.id}:${stage}:${fingerprint}`) ?? 0,
    };
    const pinnedInput = { ...input, whiteboardTeachingPolicy: 'reasoning-board-v1' as const };
    try {
      const first = await generateClassroom(pinnedInput, options);
      expect(stream).toHaveBeenCalledTimes(3); // page + initial board + bounded repair
      const actionWrites = raws.writes.filter((record) => record.stage === 'actions');
      expect(actionWrites.map((record) => record.source)).toEqual(['scene-actions', 'scene-whiteboard-repair']);
      expect(actionWrites.map((record) => record.text)).toEqual([initialResponse, repairedResponse]);
      expect(new Set(actionWrites.map((record) => record.inputFingerprint)).size).toBe(2);
      expect(new Set(actionAttempts).size).toBe(2);
      expect(actionAttempts[1]).toBe(fingerprintGenerationValue({ actionInputFingerprint: actionAttempts[0],
        whiteboardRepairPolicy: 'reasoning-board-v1-local-repair' }));
      for (const record of actionWrites) expect(raws.validated).toHaveBeenCalledWith(expect.objectContaining({
        stage: 'actions', inputFingerprint: record.inputFingerprint, accepted: true,
      }));
      expect(first.scenes[0]!.teachingToolPlan![0]!.whiteboard!.steps).toHaveLength(3);
      expect(first.scenes[0]!.actions!.filter((action) => action.type === 'speech').map((action) => action.text)).toEqual([text]);
      // Simulate a crash after both paid drafts, before their compiled action stage was saved.
      stages.stages.delete(`${page.id}:actions`);
      stream.mockClear();
      const resumed = await generateClassroom(pinnedInput, options);
      expect(stream).not.toHaveBeenCalled();
      expect(actionAttempts).toHaveLength(2);
      expect(raws.writes.filter((record) => record.stage === 'actions')).toHaveLength(2);
      expect(resumed.scenes[0]!.actions).toEqual(first.scenes[0]!.actions);
    } finally { stream.mockRestore(); }
  });

  it('upgrades a complete legacy manuscript scene while retaining its page, identity and exact audio', async () => {
    const { page, sourceOptions } = sourceFixture();
    page.teachingBrief!.manuscript = { sectionId: 'source-section', segmentIds: ['saved-speech'] };
    const teachingManuscripts = [{ sectionId: 'source-section', segments: [{ id: 'saved-speech', text: '核对实际出处，判断能否支持结论。' }] }];
    const stages = capacityStageStore();
    mocks.ai.mockImplementation(async (system: string, prompt: string) => {
      if (!system.includes('MANUSCRIPT_VISUAL_ACTIONS_V3')) return JSON.stringify(authoredContent);
      const request = JSON.parse(prompt);
      const target = request.actualSlide.elements.find((element: { content?: string }) => element.content?.includes('独立来源'));
      return JSON.stringify({ pageId: page.id, cues: [{ speechId: 'saved-speech', type: 'spotlight',
        target: { elementId: target.id }, speechAnchor: { quote: '核对实际出处', occurrence: 0 } }] });
    });
    const first = await generateClassroom(input, { preparedOutlines: [page], ...sourceOptions, teachingManuscripts, ...stages.callbacks });
    const legacy = structuredClone(first.scenes[0]!);
    delete legacy.visualActionRevision;
    legacy.actions = legacy.actions!.filter((action) => action.type === 'speech').map((action) => ({ ...action,
      audioId: 'original-audio', audioUrl: '/original.mp3', audioDurationSec: 9 }));
    const savedCanvas = structuredClone(legacy.content);
    // The complete legacy scene is the only remaining content/media checkpoint.
    stages.stages.clear();
    mocks.ai.mockClear();
    const onSceneCompleted = vi.fn();
    const resumed = await generateClassroom(input, { preparedOutlines: [page], ...sourceOptions, teachingManuscripts,
      ...stages.callbacks, loadSceneCheckpoint: async () => legacy, onSceneCompleted });
    expect(mocks.ai).toHaveBeenCalledOnce();
    expect(mocks.ai.mock.calls[0]![0]).toContain('MANUSCRIPT_VISUAL_ACTIONS_V3');
    expect(resumed.scenes[0]).toMatchObject({ id: legacy.id, content: savedCanvas, visualActionRevision: MANUSCRIPT_VISUAL_ACTION_VERSION });
    expect(resumed.scenes[0]!.actions).toContainEqual(expect.objectContaining({ type: 'speech', id: 'saved-speech',
      text: teachingManuscripts[0]!.segments[0]!.text, audioUrl: '/original.mp3', audioId: 'original-audio' }));
    expect(resumed.scenes[0]!.actions).toContainEqual(expect.objectContaining({ type: 'spotlight' }));
    const payload = stages.stages.get(`${page.id}:actions`)!.payload as { actions: unknown; visualActionRevision: string };
    expect(payload).toEqual({ actions: JSON.parse(JSON.stringify(resumed.scenes[0]!.actions)), visualActionRevision: MANUSCRIPT_VISUAL_ACTION_VERSION });
    expect(onSceneCompleted).toHaveBeenCalledOnce();
  });

  it('repairs an unversioned action stage and resumes only actions after a provider failure', async () => {
    const { page, sourceOptions } = sourceFixture();
    page.teachingBrief!.manuscript = { sectionId: 'source-section', segmentIds: ['saved-speech'] };
    const teachingManuscripts = [{ sectionId: 'source-section', segments: [{ id: 'saved-speech', text: '核对实际出处。' }] }];
    const stages = capacityStageStore();
    let failing = true;
    mocks.ai.mockImplementation(async (system: string) => {
      if (!system.includes('MANUSCRIPT_VISUAL_ACTIONS_V3')) return JSON.stringify(authoredContent);
      if (failing) throw new Error('action provider unavailable');
      return JSON.stringify({ pageId: page.id, cues: [] });
    });
    const options = { preparedOutlines: [page], ...sourceOptions, teachingManuscripts, ...stages.callbacks };
    await expect(generateClassroom(input, options)).rejects.toThrow('action provider unavailable');
    const savedContent = structuredClone(stages.stages.get(`${page.id}:content`));
    expect(savedContent).toBeDefined();
    expect(stages.stages.has(`${page.id}:actions`)).toBe(false);
    failing = false;
    mocks.ai.mockClear();
    const resumed = await generateClassroom(input, options);
    expect(mocks.ai).toHaveBeenCalledOnce();
    expect(stages.stages.get(`${page.id}:content`)).toEqual(savedContent);
    const savedActions = stages.stages.get(`${page.id}:actions`)!;
    const payload = savedActions.payload as { actions: unknown; visualActionRevision?: string };
    delete payload.visualActionRevision;
    mocks.ai.mockClear();
    const repaired = await generateClassroom(input, options);
    expect(mocks.ai).toHaveBeenCalledOnce();
    expect(repaired.scenes[0]!.actions).toEqual(resumed.scenes[0]!.actions);
    expect(stages.stages.get(`${page.id}:actions`)!.payload).toMatchObject({ visualActionRevision: MANUSCRIPT_VISUAL_ACTION_VERSION });
  });

  it('keeps a visual-only manuscript page silent with an observation pause and no narration request', async () => {
    const { page, sourceOptions } = sourceFixture();
    page.teachingBrief!.manuscript = { sectionId: 'source-section', segmentIds: [] };
    mocks.ai.mockResolvedValue(JSON.stringify(authoredContent));
    const result = await generateClassroom(input, { preparedOutlines: [page], ...sourceOptions,
      teachingManuscripts: [{ sectionId: 'source-section', segments: [] }] });
    expect(mocks.ai).toHaveBeenCalledOnce();
    expect(mocks.narrationInput).not.toHaveBeenCalled();
    const speech = (result.scenes[0]!.actions ?? []).filter((action) => action.type === 'speech');
    expect(speech).toEqual([expect.objectContaining({ text: '', timelinePausePurpose: 'learner-reflection' })]);
  });

  it('generates visual content once beside unchanged narration and replays the saved raw response', async () => {
    const { page, modelResponse, items, sourceOptions } = restoredNativeFixture();
    const stages = capacityStageStore();
    const raw = visualRawCheckpointStore();
    mocks.ai.mockImplementation(async (system: string) => modelResponse(system));
    const first = await generateClassroom(input, { preparedOutlines: [page],
      ...sourceOptions, ...stages.callbacks, ...raw.callbacks });
    expect(mocks.ai).toHaveBeenCalledTimes(2);
    expect(mocks.ai.mock.calls.filter(([system]) => system.includes('PPT_RESTORED_NATIVE_4615'))).toHaveLength(1);
    const nativeRequest = mocks.ai.mock.calls.find(([system]) => system.includes('PPT_RESTORED_NATIVE_4615'))!;
    expect(nativeRequest[1]).not.toContain('## 页面容量预检');
    expect(nativeRequest[0]).toContain('Write literal rich text in the native slots');
    expect(mocks.ai.mock.calls.filter(([system]) => system.includes('PPT_VISUAL_PROJECTION_V1'))).toHaveLength(0);
    expect(first.scenes[0]?.content.type).toBe('slide');
    if (first.scenes[0]!.content.type !== 'slide') throw new Error('Expected slide');
    expect(first.scenes[0]!.content.canvas.displayItems).toBeUndefined();
    for (const item of items) expect(JSON.stringify(first.scenes[0]!.content.canvas.elements)).toContain(item.text);
    expect(first.scenes[0]!.content.canvas.presentationProjection).toBeUndefined();
    for (const item of items) expect(first.scenes[0]!.content.canvas.contentBindings)
      .toContainEqual(expect.objectContaining({ sourceContentId: item.sourceContentIds[0] }));
    const drafts = raw.writes.filter((record) => record.stage === 'content');
    expect(drafts.map((record) => record.source)).toEqual(['slide-visual-native']);
    expect(JSON.parse(drafts[0]!.text)).toEqual(restoredNativeResponse(items));
    expect(drafts[0]!.inputFingerprint).not.toBe(raw.writes.find((record) => record.stage === 'narration')!.inputFingerprint);
    for (const draft of drafts) {
      expect(`${draft.system}\n${draft.prompt}`).toContain('采用的原始教材');
      expect(`${draft.system}\n${draft.prompt}`).toContain(sourceLabels[2]);
      expect(raw.validated).toHaveBeenCalledWith(expect.objectContaining({
        stage: 'content', inputFingerprint: draft.inputFingerprint, accepted: true,
      }));
      expect(stages.stages.get(`${page.id}:content`)!.inputFingerprint).not.toBe(draft.inputFingerprint);
    }
    const narrationStage = structuredClone(stages.stages.get(`${page.id}:narration`));
    stages.stages.delete(`${page.id}:content`);
    mocks.ai.mockClear();
    raw.validated.mockClear();
    const resumed = await generateClassroom(input, { preparedOutlines: first.assetContext.outlines,
      ...sourceOptions, ...stages.callbacks, ...raw.callbacks });
    expect(mocks.ai).not.toHaveBeenCalled();
    expect(raw.writes.filter((record) => record.stage === 'content')).toHaveLength(1);
    if (resumed.scenes[0]!.content.type !== 'slide') throw new Error('Expected slide');
    expect(resumed.scenes[0]!.content.canvas.elements).toEqual(first.scenes[0]!.content.canvas.elements);
    expect(resumed.scenes[0]!.content.canvas.displayItems).toEqual(first.scenes[0]!.content.canvas.displayItems);
    expect(resumed.scenes[0]!.content.canvas.contentBindings).toEqual(first.scenes[0]!.content.canvas.contentBindings);
    expect(resumed.scenes[0]?.actions).toEqual(first.scenes[0]?.actions);
    expect(stages.stages.get(`${page.id}:narration`)).toEqual(narrationStage);
    for (const draft of drafts) expect(raw.validated).toHaveBeenCalledWith(expect.objectContaining({
      stage: 'content', inputFingerprint: draft.inputFingerprint, accepted: true,
    }));
  });

  it.each(['unknown-source-binding', 'omitted-quantity'])('keeps native first-draft content and diagnoses %s without changing sources or speech', async (failure) => {
    const { page, items, spoken: fixtureSpeech, sourceOptions } = restoredNativeFixture();
    const displayed = page.teachingBrief.teachingPlan.presentationContent;
    let spoken = fixtureSpeech;
    if (failure === 'unknown-source-binding') items[1]!.sourceContentIds = ['not-an-adopted-source'];
    if (failure === 'omitted-quantity') {
      const condition = '实践至少进行3次。';
      displayed[1] = `${displayed[1]}；${condition}`;
      sourceOptions.sourceEvidence.items[0]!.content += condition;
      sourceOptions.sourceEvidence.items[0]!.source.quote += condition;
      spoken += condition;
    }
    const original = structuredClone({ page, sourceOptions });
    const raw = visualRawCheckpointStore();
    mocks.ai.mockImplementation(async (system: string) => {
      if (system.includes('PPT_RESTORED_NATIVE_4615')) return JSON.stringify(restoredNativeResponse(items));
      if (system.includes('PPT_VISUAL_REVIEW_V1') || system.includes('# Slide Content Generator')) {
        throw new Error('Deterministic contract findings must not queue another content request');
      }
      return JSON.stringify([{ type: 'text', content: spoken }]);
    });
    const result = await generateClassroom(input, { preparedOutlines: [page],
      ...sourceOptions, ...raw.callbacks });
    expect(mocks.ai).toHaveBeenCalledTimes(2);
    expect(mocks.ai.mock.calls.filter(([system]) => system.includes('PPT_RESTORED_NATIVE_4615'))).toHaveLength(1);
    expect(mocks.ai.mock.calls.filter(([system]) => system.includes('PPT_VISUAL_PROJECTION_V1'))).toHaveLength(0);
    const native = result.scenes[0]?.content;
    if (!native || native.type !== 'slide') throw new Error('Expected native slide');
    const visible = JSON.stringify(native.canvas.elements);
    for (const item of items) expect(visible).toContain(item.text);
    if (failure === 'omitted-quantity') expect(visible).not.toContain('实践至少进行3次');
    expect(result.scenes[0]?.actions?.find((action) => action.type === 'speech')).toMatchObject({ text: spoken });
    expect(mocks.narrationInput.mock.calls[0]![0].pages[0].outline.teachingBrief.teachingPlan.presentationContent).toEqual(displayed);
    expect(mocks.narrationInput.mock.calls[0]![0].sourceEvidence).toEqual(sourceOptions.sourceEvidence);
    expect(result.qualityReport.warnings).toContainEqual(expect.stringContaining(failure === 'unknown-source-binding'
      ? 'unknown display source: not-an-adopted-source' : 'Restored native display quantity:'));
    const drafts = raw.writes.filter((record) => record.stage === 'content');
    expect(drafts.map((record) => record.source)).toEqual(['slide-visual-native']);
    expect({ page, sourceOptions }).toEqual(original);
  });

  it('restores accepted visual stages and completed audio without any model call', async () => {
    const { page, modelResponse, sourceOptions } = restoredNativeFixture();
    const stages = capacityStageStore();
    const complete = completedPageStore();
    mocks.ai.mockImplementation(async (system: string) => modelResponse(system));
    const first = await generateClassroom(input, { preparedOutlines: [page],
      ...sourceOptions, ...stages.callbacks, ...complete.callbacks });
    const acceptedStages = structuredClone([...stages.stages]);
    for (const action of complete.pages.get(page.id)!.scene.actions ?? []) {
      if (action.type === 'speech') action.audioUrl = `/preserved-visual-audio/${action.id}.wav`;
    }
    const savedActions = structuredClone(complete.pages.get(page.id)!.scene.actions);
    expect(savedActions?.some((action) => action.type === 'speech' && action.audioUrl)).toBe(true);
    mocks.ai.mockClear();
    mocks.narrationInput.mockClear();
    const resumed = await generateClassroom(input, { preparedOutlines: first.assetContext.outlines,
      ...sourceOptions, ...stages.callbacks, ...complete.callbacks });
    expect(mocks.ai).not.toHaveBeenCalled();
    expect(mocks.narrationInput).not.toHaveBeenCalled();
    expect(resumed.scenes[0]?.content).toEqual(first.scenes[0]?.content);
    expect(resumed.scenes[0]?.actions).toEqual(savedActions);
    expect([...stages.stages]).toEqual(acceptedStages);
    expect(resumed.assetContext.outlines[0]?.targetDurationSec).toBe(page.targetDurationSec);
  });

  it.each([false, true])('sends original sources to both first calls without changing adoption identity (directory=%s)', async (directory) => {
    const { page, sourceOptions } = sourceFixture();
    const teachingAuthoringKnowledge = [{ id: 'unadopted-point', authoring: {
      claims: [{ id: 'unadopted-claim', kind: 'derived' as const, text: '未引用的目录条目不扩大讲授范围', sources: [] }],
      examples: [], exampleCoverage: [],
    } }];
    const authoringOptions = directory ? { teachingAuthoringKnowledge } : {};
    const recovery = sourceCheckpointStore();
    mocks.ai.mockImplementation(async (system: string) => system.includes('# Slide Content Generator')
      ? JSON.stringify(authoredContent) : JSON.stringify([{ type: 'text', content: `我们先看实际课堂。教材提出${sourceLabels.join('；')}。以项目任务为例，难度要跟学生已有能力匹配。` }]));
    const result = await generateClassroom({ ...input, sceneOutlines: [page] }, {
      preparedOutlines: [page], generationOutlineIds: [page.id], ...sourceOptions, ...authoringOptions, ...recovery.callbacks,
    });
    expect(mocks.ai.mock.calls.filter(([system]) => system.includes('# Slide Content Generator'))).toHaveLength(1);
    expect(mocks.ai.mock.calls.filter(([system]) => system === 'Section teaching narration')).toHaveLength(1);
    expect(mocks.contentInput.mock.calls[0][1]).toMatchObject(sourceOptions);
    expect(mocks.narrationInput.mock.calls[0][0]).toMatchObject(sourceOptions);
    if (directory) {
      expect(mocks.contentInput.mock.calls[0][1].teachingAuthoringKnowledge).toEqual(teachingAuthoringKnowledge);
      expect(mocks.narrationInput.mock.calls[0][0].teachingAuthoringKnowledge).toEqual(teachingAuthoringKnowledge);
    }
    expect(result.assetContext.narrationSourceFingerprint).toBe(fingerprintGenerationValue(sourceOptions));
    expect(mocks.narrationInput.mock.calls[0][0].sourceAuthoringPageIds).toBeUndefined();
    const firstBodyPrompt = mocks.ai.mock.calls.find(([system]) => system.includes('# Slide Content Generator'))![1];
    expect(firstBodyPrompt).toContain('采用的原始教材');
    expect(firstBodyPrompt).toContain(sourceLabels[2]);
    expect(firstBodyPrompt).not.toContain('未引用的目录条目不扩大讲授范围');
    expect(recovery.checkpoints.size).toBe(0);
    expect(mocks.replan).not.toHaveBeenCalled();
    expect(result.scenes[0].content.type).toBe('slide');
    if (result.scenes[0].content.type === 'slide') {
      expect(JSON.stringify(result.scenes[0].content.canvas.elements)).not.toContain(sourceLabels[2]);
    }
    expect(result.scenes[0].actions?.some((action) => action.type === 'speech' && action.text.includes(sourceLabels[2]))).toBe(true);
  });

  it('reuses source-valid stage caches when only derived source IDs change while retaining the guard for changed original book facts', async () => {
    const { page, sourceOptions } = sourceFixture();
    const store = capacityStageStore();
    const complete = completedPageStore();
    mocks.ai.mockImplementation(async (system: string) => system.includes('# Slide Content Generator')
      ? JSON.stringify(authoredContent) : JSON.stringify([{ type: 'text', content: `我们结合一个项目来理解教材建议。${sourceLabels.join('；')}。` }]));
    const original = await generateClassroom({ ...input, sceneOutlines: [page] }, {
      preparedOutlines: [page], ...store.callbacks, ...complete.callbacks, ...sourceOptions,
    });
    const originalNarration = structuredClone(store.stages.get(`${page.id}:narration`));
    expect(originalNarration?.inputFingerprint).toBeTruthy();
    const originalSourceResolver = sourceGrounding.pageOriginalTeachingSources;
    const derivedCatalog = vi.spyOn(sourceGrounding, 'pageOriginalTeachingSources').mockImplementation((current, options) => {
      const sources = originalSourceResolver(current, options);
      return { ...sources, authoritativeAnchors: sources.authoritativeAnchors.map((anchor, index) => ({
        ...anchor, id: `renumbered-source-${index + 101}`,
      })) };
    });
    try {
      mocks.ai.mockClear();
      const resumed = await generateClassroom({ ...input, sceneOutlines: [page] }, {
        preparedOutlines: original.assetContext.outlines, ...store.callbacks, ...complete.callbacks, ...sourceOptions,
        hasSceneContentCheckpoint: () => true,
      });
      expect(derivedCatalog).toHaveBeenCalled();
      expect(mocks.ai).not.toHaveBeenCalled();
      expect(store.stages.get(`${page.id}:narration`)).toEqual(originalNarration);
      expect(resumed.scenes[0].content).toEqual(original.scenes[0].content);
      expect(resumed.scenes[0].actions).toEqual(original.scenes[0].actions);

      const newCondition = '在涉及个人数据的任务中，还需要说明数据隐私保护的必要条件。';
      const evidence = sourceOptions.sourceEvidence;
      const changedEvidence: CourseEvidenceSnapshot = { ...evidence, version: 2, fingerprint: 'original-book-source-v2',
        selections: [{ revisionId: 'book-revision-v2', primary: true, sectionIds: [] }],
        items: evidence.items.map((item) => ({ ...item, content: `${item.content}${newCondition}`,
          source: { ...item.source, revisionId: 'book-revision-v2', revisionVersion: 2,
            quote: `${item.source.quote}${newCondition}` } })),
      };
      mocks.ai.mockResolvedValue(JSON.stringify([{ type: 'text', content: `${sourceLabels.join('；')}。${newCondition}` }]));
      const revised = await generateClassroom({ ...input, sceneOutlines: [page] }, {
        preparedOutlines: resumed.assetContext.outlines, ...store.callbacks, ...complete.callbacks,
        ...sourceOptions, sourceEvidence: changedEvidence, hasSceneContentCheckpoint: () => true,
      });
      expect(mocks.ai).toHaveBeenCalledOnce();
      expect(mocks.ai.mock.calls[0][0]).toBe('Section teaching narration');
      expect(mocks.narrationInput.mock.calls.at(-1)![0].sourceEvidence).toEqual(changedEvidence);
      expect(mocks.narrationInput.mock.calls.at(-1)![0].sourceAuthoringPageIds).toBeUndefined();
      expect(store.stages.get(`${page.id}:narration`)?.inputFingerprint).not.toBe(originalNarration?.inputFingerprint);
      expect(revised.scenes[0].content).toEqual(original.scenes[0].content);
      expect(revised.scenes[0].actions?.some((action) => action.type === 'speech' && action.text.includes(newCondition))).toBe(true);
    } finally {
      derivedCatalog.mockRestore();
    }
  });

  it('restores an audited legacy section input with unchanged page, body and model without rewriting speech or audio', async () => {
    const { page, sourceOptions } = sourceFixture();
    const store = capacityStageStore();
    const complete = completedPageStore();
    mocks.ai.mockImplementation(async (system: string) => system.includes('# Slide Content Generator')
      ? JSON.stringify(authoredContent) : JSON.stringify([{ type: 'text', content: `先看这个具体项目。${sourceLabels.join('；')}。这个条件解释了为什么不能直接套用同一任务难度。` }]));
    const original = await generateClassroom({ ...input, sceneOutlines: [page] }, {
      preparedOutlines: [page], ...store.callbacks, ...complete.callbacks, ...sourceOptions,
    });
    const narrationStage = store.stages.get(`${page.id}:narration`)!;
    // The authenticated envelope supplies the exact historical stage hash;
    // it need not be guessed from today's derived authoring metadata.
    const historicalInput = fingerprintGenerationValue({ historicalSectionContext: narrationStage.inputFingerprint });
    narrationStage.inputFingerprint = historicalInput;
    for (const action of complete.pages.get(page.id)!.scene.actions ?? []) {
      if (action.type === 'speech') action.audioUrl = `/preserved-legacy-audio/${action.id}.wav`;
    }
    const before = structuredClone(complete.pages.get(page.id)!.scene.actions);
    const baseline = { scenes: original.scenes, outlines: original.assetContext.outlines,
      narrationInputFingerprints: { [page.lectureSectionId!]: [historicalInput] } };
    mocks.ai.mockClear();
    mocks.narrationInput.mockClear();
    const restored = await generateClassroom({ ...input, sceneOutlines: [page] }, {
      preparedOutlines: original.assetContext.outlines, ...store.callbacks, ...complete.callbacks, ...sourceOptions,
      sourceNarrationBaseline: baseline, hasSceneContentCheckpoint: () => true,
    });
    expect(mocks.ai).not.toHaveBeenCalled();
    expect(mocks.narrationInput).not.toHaveBeenCalled();
    expect(mocks.insertionInput).not.toHaveBeenCalled();
    expect(restored.scenes[0].actions).toEqual(before);
    expect(store.stages.get(`${page.id}:narration`)!.payload).toEqual(narrationStage.payload);
    expect(store.stages.get(`${page.id}:narration`)!.inputFingerprint).not.toBe(historicalInput);
  });

  it.each(['outline', 'body', 'model', 'missing-page', 'missing-fingerprint'] as const)(
    'rejects legacy input recovery when its authenticated %s no longer matches the section', async (mismatch) => {
      const { page, sourceOptions } = sourceFixture();
      const store = capacityStageStore();
      mocks.ai.mockImplementation(async (system: string) => system.includes('# Slide Content Generator')
        ? JSON.stringify(authoredContent) : JSON.stringify([{ type: 'text', content: sourceLabels.join('；') }]));
      const original = await generateClassroom({ ...input, sceneOutlines: [page] }, {
        preparedOutlines: [page], ...store.callbacks, ...sourceOptions,
      });
      const stage = store.stages.get(`${page.id}:narration`)!;
      const historicalInput = fingerprintGenerationValue({ historicalSectionContext: stage.inputFingerprint });
      stage.inputFingerprint = historicalInput;
      const baseline = { scenes: structuredClone(original.scenes), outlines: structuredClone(original.assetContext.outlines),
        narrationInputFingerprints: { [page.lectureSectionId!]: [historicalInput] } };
      if (mismatch === 'outline') baseline.outlines[0].keyPoints.push('另一项实际教学责任');
      if (mismatch === 'body' && baseline.scenes[0].content.type === 'slide') baseline.scenes[0].content.canvas.elements.pop();
      if (mismatch === 'model') stage.modelFingerprint = 'different-generation-model';
      if (mismatch === 'missing-page') baseline.outlines = [];
      if (mismatch === 'missing-fingerprint') baseline.narrationInputFingerprints[page.lectureSectionId!] = [];
      mocks.ai.mockClear();
      mocks.narrationInput.mockClear();
      await generateClassroom({ ...input, sceneOutlines: [page] }, {
        preparedOutlines: original.assetContext.outlines, ...store.callbacks, ...sourceOptions,
        sourceNarrationBaseline: baseline, hasSceneContentCheckpoint: () => true,
      });
      expect(mocks.ai).toHaveBeenCalledOnce();
      expect(mocks.narrationInput).toHaveBeenCalledOnce();
      expect(mocks.insertionInput).not.toHaveBeenCalled();
      expect(mocks.narrationInput.mock.calls[0][0].sourceAuthoringPageIds).toBeUndefined();
    },
  );

  it('reuses the saved first draft without a source-content rejection or rewriting any page', async () => {
    const { page, sourceOptions } = sourceFixture();
    const other = { ...capacityPage('other', 'other-section'), order: 1 };
    const store = capacityStageStore();
    mocks.ai.mockImplementation(async (system: string) => system.includes('# Slide Content Generator')
      ? JSON.stringify(authoredContent) : JSON.stringify(narration));
    await generateClassroom(input, { preparedOutlines: [page, other], ...store.callbacks });
    const original = structuredClone([...store.stages]);
    mocks.ai.mockClear();
    const result = await generateClassroom(input, { preparedOutlines: [page, other], ...store.callbacks, ...sourceOptions });
    expect(result.scenes).toHaveLength(2);
    expect(mocks.ai).not.toHaveBeenCalled();
    expect(mocks.insertionInput).not.toHaveBeenCalled();
    // Adopting optional original-source context migrates only the cache hash.
    // The full bodies, narration, actions and authenticated page/model identities remain identical.
    const stableStages = (values: Array<[string, SceneStageCheckpointSnapshot]>) => values.map(([id, checkpoint]) => {
      const { inputFingerprint: _migratedContext, ...unchanged } = checkpoint;
      return [id, unchanged];
    });
    expect(stableStages([...store.stages])).toEqual(stableStages(original));
  });

  it('persists and resumes the complete first narration without a source completeness gate or another author call', async () => {
    const { page, sourceOptions } = sourceFixture();
    const store = capacityStageStore();
    const complete = completedPageStore();
    const raw = new Map<string, string>();
    const rawCallbacks = {
      onStageAuthoringResponse: (record: { outline: SceneOutline; stage: string; text: string }) => { raw.set(`${record.outline.id}:${record.stage}`, record.text); },
      loadStageAuthoringResponse: (page: SceneOutline, stage: string) => raw.get(`${page.id}:${stage}`) ?? null,
    };
    mocks.ai.mockImplementation(async (system: string) => system.includes('# Slide Content Generator')
      ? JSON.stringify(authoredContent) : JSON.stringify(narration));
    const first = await generateClassroom(input, { preparedOutlines: [page], ...store.callbacks, ...complete.callbacks, ...rawCallbacks, ...sourceOptions });
    expect(mocks.ai).toHaveBeenCalledTimes(2);
    expect(raw.has(`${page.id}:narration`)).toBe(true);
    expect(store.stages.has(`${page.id}:narration`)).toBe(true);
    const stages = structuredClone([...store.stages]);
    mocks.ai.mockClear();
    const resumed = await generateClassroom(input, { preparedOutlines: [page], ...store.callbacks, ...complete.callbacks, ...rawCallbacks, ...sourceOptions });
    expect(mocks.ai).not.toHaveBeenCalled();
    expect([...store.stages]).toEqual(stages);
    expect(resumed.scenes[0].content).toEqual(first.scenes[0].content);
    expect(resumed.scenes[0].actions).toEqual(first.scenes[0].actions);
  });

  it.each([false, true])('reuses a completed middle-section trial after promotion with a new spoken bridge (missing narration stage=%s)', async (missingStage) => {
    const { page: sourcePage, sourceOptions } = sourceFixture();
    const previous = { ...capacityPage('previous-page', 'previous-section'), order: 0 };
    const page = { ...sourcePage, order: 1, sourcePageIds: [sourcePage.id], sectionPlanVersion: 'accepted-trial-split' };
    const sibling = { ...page, id: 'trial-sibling', order: 2 };
    const quiz: SceneOutline = { id: 'trial-check', type: 'quiz', title: '试生成小测', description: '检查证据判断',
      keyPoints: ['证据判断'], order: 3, lectureSectionId: page.lectureSectionId, knowledgePointIds: ['evidence'],
      generationPurpose: 'knowledge-teaching', quizConfig: { questionCount: 2, difficulty: 'medium', questionTypes: ['single'] } };
    const following = { ...capacityPage('following-page', 'following-section'), order: 4 };
    const full = [previous, { ...sourcePage, order: 1, targetDurationSec: 62, estimatedDuration: 62,
      plannedTiming: { role: 'teaching' as const, narrationSec: 62, learnerActivitySec: 0, transitionSec: 0 } }, quiz, following];
    const store = capacityStageStore();
    const complete = completedPageStore();
    const raw = new Map<string, AuthoringResponseCheckpoint>();
    const attempts = new Map<string, number>();
    const callbacks: Pick<GenerateClassroomOptions, 'onStageAuthoringResponse' | 'loadStageAuthoringResponse'
      | 'onSceneStageAttempt' | 'loadSceneStageAttemptCount'> = {
      onStageAuthoringResponse: (record) => { raw.set(`${record.outline.id}:${record.stage}`, {
        schemaVersion: 1, pageKey: record.outline.id, stage: record.stage,
        outlineFingerprint: fingerprintSceneOutline(record.outline), modelFingerprint: record.modelFingerprint,
        inputFingerprint: record.inputFingerprint, source: record.source, text: record.text, complete: record.complete,
        systemCharacters: record.system.length, promptCharacters: record.prompt.length,
      }); },
      loadStageAuthoringResponse: (outline, stage, modelFingerprint, inputFingerprint) => restoreAuthoringResponse({
        outline, stage, modelFingerprint, inputFingerprint, checkpoint: raw.get(`${outline.id}:${stage}`),
      }),
      onSceneStageAttempt: (outline, stage, count) => { attempts.set(`${outline.id}:${stage}`, count); },
      loadSceneStageAttemptCount: (outline, stage) => attempts.get(`${outline.id}:${stage}`) ?? 0,
    };
    mocks.callContext.mockImplementation((call: AICallFn, context: CourseGenerationAiCallContext) => async (...args: Parameters<AICallFn>) => {
      if (context.attemptsStarted) throw new Error('this authoring request has already started; reuse its saved draft');
      await context.onAttemptStarting?.({ attempt: 0, totalAttempt: 1, queuedAt: 0, slotAcquiredAt: 0, queueMs: 0 });
      return call(...args);
    });
    mocks.ai.mockImplementation(async (system: string) => system.includes('# Slide Content Generator')
      ? JSON.stringify(authoredContent) : system.includes('# Quiz Narration Generator') ? JSON.stringify({
        questions: [{ id: 'q1', type: 'single', question: '哪一种来源能够支持事实判断？',
          options: [{ value: 'a', label: '独立证据' }, { value: 'b', label: '同源转载' },
            { value: 'c', label: '表达流畅' }, { value: 'd', label: '重复名称' }], answer: 'a',
          knowledgePointIds: ['evidence'], analysis: '独立来源能够支持事实判断。' }],
        phaseNarration: [{ type: 'text', phase: 'intro', content: '先独立判断证据，再核对理由。' },
          { type: 'text', phase: 'review-guidance', content: '核对解析中的判断依据。' },
          { type: 'text', phase: 'handoff', content: '接下来继续学习新内容。' }],
      }) : JSON.stringify(narration));
    const trial = await generateClassroom({ ...input, sceneOutlines: full }, {
      preparedOutlines: [previous, page, sibling, quiz, following], generationOutlineIds: [page.id, quiz.id],
      ...store.callbacks, ...complete.callbacks, ...callbacks, ...sourceOptions,
    });
    const savedStages = [page, sibling].map((page) => structuredClone(store.stages.get(`${page.id}:narration`)!));
    const historicalFingerprint = fingerprintGenerationValue('immutable accepted trial context');
    if (missingStage) {
      // Earlier accepted trials may lack their original global authoring context.
      // The runner audits this finite hash against the immutable request and stages.
      for (const current of [page, sibling]) store.stages.get(`${current.id}:narration`)!.inputFingerprint = historicalFingerprint;
      raw.get(`${page.id}:narration`)!.inputFingerprint = fingerprintGenerationValue({
        inputFingerprint: historicalFingerprint, contract: COURSE_FIRST_PASS_CONTRACT_VERSION, protocol: 'source-catalog-v1',
      });
    }
    const savedRaw = structuredClone(raw.get(`${page.id}:narration`)!);
    expect(attempts.get(`${page.id}:narration`)).toBe(1);
    if (missingStage) store.stages.delete(`${sibling.id}:narration`);
    mocks.ai.mockClear();
    mocks.narrationInput.mockClear();
    const onStageAuthoringValidated = vi.fn();
    expect(trial.assetContext.outlines.find((page) => page.id === quiz.id)?.quizConfig?.questionCount).toBe(1);
    const promoted = [previous, ...trial.assetContext.outlines.map((page, index) => ({
      ...page, order: index + 10 })), following];
    const result = await generateClassroom({ ...input, sceneOutlines: promoted }, {
      preparedOutlines: promoted, ...store.callbacks, ...complete.callbacks, ...callbacks, ...sourceOptions, onStageAuthoringValidated,
      completedTestLesson: { target: { sectionId: page.lectureSectionId!, sectionTitle: '试生成小节',
        sceneOutlineIds: [page.id, quiz.id], durationSeconds: 62 }, outlines: trial.assetContext.outlines,
        progression: trial.assetContext.narrationProgression },
      ...(missingStage ? { sourceNarrationBaseline: { scenes: trial.scenes, outlines: trial.assetContext.outlines,
        narrationInputFingerprints: { [page.lectureSectionId!]: [historicalFingerprint] } } } : {}),
    });
    expect(result.scenes).toHaveLength(5);
    // Only the previously ungenerated sections call the model. Adding the next
    // actual opening must also preserve the completed trial's quiz and phases.
    expect(mocks.ai).toHaveBeenCalledTimes(4);
    const trialQuiz = trial.scenes.find((scene) => scene.outlineId === quiz.id)!;
    expect(result.scenes.find((scene) => scene.outlineId === quiz.id)?.content).toEqual(trialQuiz.content);
    expect(result.scenes.find((scene) => scene.outlineId === quiz.id)?.actions).toEqual(trialQuiz.actions);
    expect(mocks.narrationInput.mock.calls[0][0].sectionId).toBe(previous.lectureSectionId);
    if (missingStage) expect(mocks.narrationInput.mock.calls[1][0].previousSectionActualNarration).toEqual(['短讲稿。']);
    for (const [index, current] of [page, sibling].entries()) {
      expect(store.stages.get(`${current.id}:narration`)?.payload).toEqual(savedStages[index].payload);
      expect(store.stages.get(`${current.id}:narration`)?.inputFingerprint).not.toBe(savedStages[index].inputFingerprint);
      expect(result.scenes.find((scene) => scene.outlineId === current.id)?.actions)
        .toEqual(trial.scenes.find((scene) => scene.outlineId === current.id)?.actions);
    }
    expect(raw.get(`${page.id}:narration`)).toEqual(savedRaw);
    expect(attempts.get(`${page.id}:narration`)).toBe(1);
    if (missingStage) expect(onStageAuthoringValidated).toHaveBeenCalledWith(expect.objectContaining({
      outline: expect.objectContaining({ id: page.id }), inputFingerprint: savedRaw.inputFingerprint, accepted: true,
    }));
  });

  it('stops profile generation on auxiliary persistence failure without silently using defaults', async () => {
    mocks.ai.mockResolvedValue(JSON.stringify({ agents: [{ name: 'Teacher', role: 'teacher', persona: '解释概念' },
      { name: 'Student', role: 'student', persona: '提出问题' }] }));
    const onAuxiliaryAuthoringResponse = vi.fn(() => { throw new Error('aux storage unavailable'); });
    await expect(generateClassroom({ ...input, agentMode: 'generate' }, { preparedOutlines: [outline], onAuxiliaryAuthoringResponse }))
      .rejects.toThrow('辅助阶段 agent-profiles 首稿未完成');
    expect(mocks.ai).toHaveBeenCalledOnce();
    expect(mocks.persist).not.toHaveBeenCalled();
  });

  it('does not replace an invalid explicit profile draft with defaults', async () => {
    mocks.ai.mockResolvedValue('{"agents":[]}');
    const onAuxiliaryAuthoringResponse = vi.fn();
    await expect(generateClassroom({ ...input, agentMode: 'generate' }, { preparedOutlines: [outline], onAuxiliaryAuthoringResponse }))
      .rejects.toThrow('no usable actors');
    expect(mocks.ai).toHaveBeenCalledOnce();
    expect(onAuxiliaryAuthoringResponse).toHaveBeenCalledOnce();
    expect(mocks.persist).not.toHaveBeenCalled();
  });

  it.each([
    [{ name: 'Teacher', role: 'teacher', persona: '解释概念' }, { name: 'Student', role: 'student', persona: '提出问题' }],
    [{ name: 'Teacher', role: 'teacher', persona: '独自讲授原概念' }],
    [{ name: 'Guide', role: 'assistant', persona: '按原教学方式引导' }, { name: 'Student', role: 'student', persona: '提出问题' }],
    [{ name: 'Primary', role: 'teacher', persona: '解释原概念' }, { name: 'Other', role: 'teacher', persona: '保留原解释风格' }],
  ].map((authoredAgents) => ({ authoredAgents })))('restores usable raw agent profiles and normalizes only roles before page authoring $authoredAgents', async ({ authoredAgents }) => {
    mocks.ai.mockResolvedValueOnce(JSON.stringify(authoredContent)).mockResolvedValueOnce(JSON.stringify(narration));
    const onAuxiliaryAuthoringResponse = vi.fn();
    const result = await generateClassroom({ ...input, agentMode: 'generate' }, { preparedOutlines: [outline], onAuxiliaryAuthoringResponse,
      loadAuxiliaryAuthoringState: (identity) => ({ ...identity, attemptsStarted: 1,
        rawResponse: JSON.stringify({ agents: authoredAgents }) }),
    });
    expect(result.stage.generatedAgentConfigs?.map(({ name, persona }) => ({ name, persona })))
      .toEqual(authoredAgents.map(({ name, persona }) => ({ name, persona })));
    expect(result.stage.generatedAgentConfigs?.filter((agent) => agent.role === 'teacher')).toHaveLength(1);
    expect(result.scenes).toHaveLength(1);
    expect(mocks.ai).toHaveBeenCalledTimes(2);
    expect(mocks.ai.mock.calls.some(([system]) => String(system).includes('Generate agent profiles'))).toBe(false);
    expect(onAuxiliaryAuthoringResponse).not.toHaveBeenCalled();
  });

  it('records an orphan activity link while preserving the executable confirmed page', async () => {
    mocks.ai.mockResolvedValueOnce(JSON.stringify(authoredContent)).mockResolvedValueOnce(JSON.stringify(narration));
    const page = { ...outline, parentActivityId: 'missing-activity' };
    const result = await generateClassroom({ ...input,
      pblProfile: { ...DEFAULT_PBL_COURSE_CONFIG, generationTemplate: 'pbl-six-stage' },
      pblActivityCatalog: [{ activityId: 'known-activity', stageKey: 'ai-learning', title: '已有活动',
        durationMin: 1, knowledgePointIds: ['evidence'] }],
    }, { preparedOutlines: [page] });
    expect(result.scenes).toHaveLength(1);
    expect(result.assetContext.outlines[0].parentActivityId).toBe('missing-activity');
    expect(result.qualityReport.warnings).toEqual([expect.stringContaining('未关联有效的一级活动')]);
    expect(mocks.ai).toHaveBeenCalledTimes(2);
  });

  it.each(['{"elements":[', JSON.stringify(authoredContent)])('preserves truncated raw text and never accepts it or buys another response: %s', async (rawResponse) => {
    const adapter = await vi.importActual<typeof import('./course-generation-ai-call')>('./course-generation-ai-call');
    const llm = await import('../ai/llm');
    const truncated = Object.assign(new Error('stream truncated after output'), {
      code: 'LLM_STREAM_TRUNCATED', isRetryable: false, rawResponse,
    });
    const stream = vi.spyOn(llm, 'callStreamingLLMText').mockRejectedValue(truncated);
    mocks.createAiCall.mockImplementation(adapter.createCourseGenerationAiCall);
    mocks.callContext.mockImplementation(adapter.withCourseGenerationAiCallContext);
    const raw = new Map<string, { text: string; complete?: boolean }>();
    const onStageAuthoringResponse = vi.fn((record: { outline: SceneOutline; stage: string; inputFingerprint: string; text: string; complete?: boolean }) => {
      raw.set(`${record.outline.id}:${record.stage}:${record.inputFingerprint}`, { text: record.text, complete: record.complete });
    });
    const onStageAuthoringValidated = vi.fn();
    const options = { preparedOutlines: [outline], onStageAuthoringResponse, onStageAuthoringValidated,
      loadStageAuthoringResponse: (page: SceneOutline, stage: string, _model: string, fingerprint: string) =>
        raw.get(`${page.id}:${stage}:${fingerprint}`) ?? null };
    try {
      await expect(generateClassroom(input, options)).rejects.toThrow('stream truncated');
      expect(onStageAuthoringResponse).toHaveBeenCalledOnce();
      expect(onStageAuthoringResponse.mock.calls[0]![0].text).toBe(rawResponse);
      expect(onStageAuthoringResponse.mock.calls[0]![0].complete).toBe(false);
      expect(onStageAuthoringValidated).not.toHaveBeenCalled();
      await expect(generateClassroom(input, options)).rejects.toThrow('首稿响应被截断');
      expect(stream).toHaveBeenCalledOnce();
      expect(onStageAuthoringResponse).toHaveBeenCalledOnce();
      expect(onStageAuthoringValidated).not.toHaveBeenCalled();
    } finally { stream.mockRestore(); }
  });

  it('persists a completed adapter response once per stage without a wrapper duplicate', async () => {
    const adapter = await vi.importActual<typeof import('./course-generation-ai-call')>('./course-generation-ai-call');
    const llm = await import('../ai/llm');
    const stream = vi.spyOn(llm, 'callStreamingLLMText')
      .mockResolvedValueOnce(JSON.stringify(authoredContent)).mockResolvedValueOnce(JSON.stringify(narration));
    mocks.createAiCall.mockImplementation(adapter.createCourseGenerationAiCall);
    mocks.callContext.mockImplementation(adapter.withCourseGenerationAiCallContext);
    const onStageAuthoringResponse = vi.fn();
    try {
      await generateClassroom(input, { preparedOutlines: [outline], onStageAuthoringResponse });
      expect(onStageAuthoringResponse).toHaveBeenCalledTimes(2);
      expect(onStageAuthoringResponse.mock.calls.map(([record]) => record.stage)).toEqual(['content', 'actions']);
      expect(onStageAuthoringResponse.mock.calls.every(([record]) => record.complete === true)).toBe(true);
    } finally { stream.mockRestore(); }
  });

  it('stops before parsing when raw-response persistence fails instead of replaying the model', async () => {
    mocks.ai.mockResolvedValue(JSON.stringify(authoredContent));
    const onSceneCompleted = vi.fn();
    const onStageAuthoringValidated = vi.fn();
    await expect(generateClassroom(input, { preparedOutlines: [outline], onSceneCompleted, onStageAuthoringValidated,
      onStageAuthoringResponse: async () => { throw new Error('raw storage unavailable'); },
    })).rejects.toThrow('raw storage unavailable');
    expect(mocks.ai).toHaveBeenCalledOnce();
    expect(onSceneCompleted).not.toHaveBeenCalled();
    expect(onStageAuthoringValidated).not.toHaveBeenCalled();
  });

  it('does not classify validation-observer persistence failure as rejected authoring or replay the provider', async () => {
    mocks.ai.mockResolvedValue(JSON.stringify(authoredContent));
    const onStageAuthoringValidated = vi.fn().mockRejectedValue(new Error('validation storage unavailable'));
    await expect(generateClassroom(input, { preparedOutlines: [outline], onStageAuthoringValidated }))
      .rejects.toThrow('validation storage unavailable');
    expect(mocks.ai).toHaveBeenCalledOnce();
    expect(onStageAuthoringValidated).toHaveBeenCalledOnce();
    expect(onStageAuthoringValidated.mock.calls[0][0]).toMatchObject({ stage: 'content', accepted: true });
  });

  it('does not revive a source-repair budget or run source-content review when restoring first drafts', async () => {
    const { page, sourceOptions } = sourceFixture();
    const store = capacityStageStore();
    const recovery = sourceCheckpointStore();
    mocks.ai.mockImplementation(async (system: string) => system.includes('# Slide Content Generator')
      ? JSON.stringify(authoredContent) : JSON.stringify(narration));
    await generateClassroom(input, { preparedOutlines: [page], ...store.callbacks });
    mocks.ai.mockClear();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const result = await generateClassroom(input, { preparedOutlines: [page], ...store.callbacks, ...sourceOptions, ...recovery.callbacks });
      expect(result.scenes).toHaveLength(1);
    }
    expect(mocks.ai).not.toHaveBeenCalled();
    expect(recovery.checkpoints.size).toBe(0);
  });

  it('rejects a malformed content response after one call while preserving its raw draft', async () => {
    const responses: string[] = [];
    const onStageAuthoringValidated = vi.fn();
    mocks.ai.mockResolvedValue('{"invalid":true}');
    await expect(generateClassroom(input, { preparedOutlines: [outline], onStageAuthoringValidated,
      onStageAuthoringResponse: ({ text }) => { responses.push(text); },
    })).rejects.toThrow(/invalid content/);
    expect(mocks.ai).toHaveBeenCalledOnce();
    expect(responses).toEqual(['{"invalid":true}']);
    expect(onStageAuthoringValidated).toHaveBeenCalledOnce();
    expect(onStageAuthoringValidated.mock.calls[0][0]).toMatchObject({ stage: 'content', accepted: false, issues: [expect.stringMatching(/invalid content/)] });
    expect(mocks.persist).not.toHaveBeenCalled();
  });

  it('keeps authored native coordinates with their diagnostic and resumes without extra authoring calls', async () => {
    const page = capacityPage('authored-native-placement');
    const raw = JSON.stringify(authoredContent);
    mocks.layout.mockResolvedValue({ status: 'checked', findings: [{ id: 'body:collision-text',
      title: '文字重叠', evidence: '已保存首稿中的两个文字区域相交' }] });
    const saved = new Map<string, string>();
    const stages = capacityStageStore();
    const onStageAuthoringValidated = vi.fn();
    const callbacks = {
      onStageAuthoringResponse: (record: { outline: SceneOutline; stage: string; text: string }) => {
        saved.set(`${record.outline.id}:${record.stage}`, record.text);
      },
      loadStageAuthoringResponse: (outline: SceneOutline, stage: string) => saved.get(`${outline.id}:${stage}`) ?? null,
    };
    mocks.ai.mockImplementation(async (system: string) => system.includes('# Slide Content Generator')
      ? raw : JSON.stringify(narration));
    const result = await generateClassroom(input, { preparedOutlines: [page], ...callbacks, ...stages.callbacks, onStageAuthoringValidated });
    expect(result.scenes).toHaveLength(1);
    expect(result.qualityReport.warnings).toEqual(expect.arrayContaining([expect.stringContaining('文字重叠')]));
    expect(mocks.ai).toHaveBeenCalledTimes(2);
    expect(saved.get(`${page.id}:content`)).toBe(raw);
    expect(onStageAuthoringValidated).toHaveBeenCalledWith(expect.objectContaining({ stage: 'content', accepted: true }));
    mocks.ai.mockClear();
    const resumed = await generateClassroom(input, { preparedOutlines: [page], ...callbacks, ...stages.callbacks });
    expect(resumed.scenes[0].content.type).toBe('slide');
    expect(result.scenes[0].content.type).toBe('slide');
    if (resumed.scenes[0].content.type === 'slide' && result.scenes[0].content.type === 'slide') {
      expect(resumed.scenes[0].content.canvas.elements).toEqual(result.scenes[0].content.canvas.elements);
    }
    expect(resumed.scenes[0].actions).toEqual(result.scenes[0].actions);
    expect(mocks.ai).not.toHaveBeenCalled();
    expect(mocks.persist).toHaveBeenCalledTimes(2);
  });

  it('keeps an inaccurate first-draft source count for final teacher review without insertion or replacement calls', async () => {
    const { page, sourceOptions } = sourceFixture();
    const text = '这里只有两个步骤。';
    mocks.ai.mockImplementation(async (system: string) => system.includes('# Slide Content Generator')
      ? JSON.stringify(authoredContent) : JSON.stringify([{ type: 'text', content: text }]));
    const result = await generateClassroom(input, { preparedOutlines: [page], ...sourceOptions });
    expect(result.scenes[0].actions?.find((action) => action.type === 'speech')).toMatchObject({ text });
    expect(mocks.ai).toHaveBeenCalledTimes(2);
    expect(mocks.insertionInput).not.toHaveBeenCalled();
  });

  it('projects adopted legacy display points locally without a teaching-design model request', async () => {
    const page = capacityPage('legacy-projection');
    const onTeachingSectionCompleted = vi.fn();
    mocks.ai.mockImplementation(async (system: string) => system.includes('# Slide Content Generator')
      ? JSON.stringify(authoredContent) : JSON.stringify(narration));
    const result = await generateClassroom(input, { preparedOutlines: [page], onTeachingSectionCompleted });
    expect(result.assetContext.outlines[0].teachingBrief?.teachingPlan?.presentationContent).toEqual(page.keyPoints);
    expect(result.assetContext.outlines[0].teachingBrief?.explanation).toBe(page.teachingBrief?.explanation);
    expect(mocks.ai).toHaveBeenCalledTimes(2);
    expect(mocks.ai.mock.calls[0][0]).toContain('# Slide Content Generator');
    expect(onTeachingSectionCompleted).not.toHaveBeenCalled();
  });

  it('retains completed content when a later compiler capacity diagnosis stops the first pass', async () => {
    const saved = [capacityPage('complete'), { ...capacityPage('overflow'), order: 1 }];
    const store = capacityStageStore();
    mocks.ai.mockResolvedValue(JSON.stringify(authoredContent));
    mocks.contentFailure.mockImplementation((page: SceneOutline) => page.id === 'overflow'
      ? { category: 'section-overload', detail: 'Measured teaching units need extra pages' } : undefined);
    await expect(generateClassroom(input, { preparedOutlines: saved, ...store.callbacks })).rejects.toThrow('Measured teaching units');
    expect(store.stages.has('complete:content')).toBe(true);
    expect(store.stages.has('overflow:content')).toBe(false);
    expect(mocks.replan).not.toHaveBeenCalled();
    expect(mocks.ai).toHaveBeenCalledOnce();
  });

  it('continues normal page generation after an infeasible capacity replanning attempt', async () => {
    mocks.capacityAssessment.mockImplementation(measuredCapacitySnapshot);
    const page = capacityPage('preflight-overflow');
    page.keyPoints = Array.from({ length: 40 }, (_, index) => `必须保留的条件${index}：依据真实资料完整解释不同学习任务中的观察与推理。`);
    page.teachingBrief = { ...page.teachingBrief!, teachingPlan: { ...page.teachingBrief!.teachingPlan!, presentationContent: page.keyPoints } };
    mocks.replan.mockResolvedValue({ status: 'infeasible', reason: 'No complete measured layout', assessments: [] });
    mocks.ai.mockImplementation(async (system: string) => system.includes('# Slide Content Generator')
      ? JSON.stringify(authoredContent) : JSON.stringify(narration));
    const result = await generateClassroom(input, { preparedOutlines: [page] });
    expect(result.scenes).toHaveLength(1);
    expect(result.assetContext.outlines[0].keyPoints).toEqual(page.keyPoints);
    expect(result.qualityReport.warnings).toEqual(expect.arrayContaining([expect.stringContaining('容量')]));
    expect(mocks.ai).toHaveBeenCalledTimes(2);
    expect(mocks.replan).toHaveBeenCalledOnce();
  });

  it('preserves the teacher-locked page plan and generates its body despite a capacity diagnosis', async () => {
    mocks.capacityAssessment.mockImplementation(measuredCapacitySnapshot);
    const page = capacityPage('teacher-locked-overflow');
    page.keyPoints = Array.from({ length: 40 }, (_, index) => `必须保留的条件${index}：依据真实资料完整解释不同学习任务中的观察与推理。`);
    page.teachingBrief = { ...page.teachingBrief!, teachingPlan: {
      ...page.teachingBrief!.teachingPlan!, presentationContent: page.keyPoints,
    } };
    mocks.ai.mockImplementation(async (system: string) => system.includes('# Slide Content Generator')
      ? JSON.stringify(authoredContent) : JSON.stringify(narration));
    const result = await generateClassroom(input, { preparedOutlines: [page], lockedOutlineIds: [page.id] });
    expect(result.scenes).toHaveLength(1);
    expect(result.assetContext.outlines[0].id).toBe(page.id);
    expect(result.assetContext.outlines[0].keyPoints).toEqual(page.keyPoints);
    expect(mocks.ai).toHaveBeenCalledTimes(2);
    expect(mocks.replan).not.toHaveBeenCalled();
  });

  it('allocates unstarted confirmed pages in the first pass and preserves completed bodies before authoring', async () => {
    mocks.capacityAssessment.mockImplementation(measuredCapacitySnapshot);
    const complete = capacityPage('completed-body');
    const pending = { ...capacityPage('capacity-pending'), order: 1 };
    pending.keyPoints = Array.from({ length: 40 }, (_, index) => `必须保留的条件${index}：依据真实资料完整解释不同学习任务中的观察与推理。`);
    pending.teachingBrief = { ...pending.teachingBrief!, teachingPlan: {
      ...pending.teachingBrief!.teachingPlan!, presentationContent: pending.keyPoints,
    } };
    let retained: SceneOutline | undefined;
    mocks.replan.mockImplementation(async (pages: SceneOutline[], context: { lockedOutlineIds: string[] }) => {
      expect(context.lockedOutlineIds).toEqual(['completed-body']);
      retained = pages[0];
      const source = pages[1]!;
      const split = Array.from({ length: 8 }, (_, index) => {
        const keyPoints = source.keyPoints.slice(index * 5, (index + 1) * 5);
        return { ...source, id: `capacity-pending-${index}`, order: index + 1, keyPoints,
          targetDurationSec: index === 7 ? 3 : 4, estimatedDuration: index === 7 ? 3 : 4,
          plannedTiming: { ...source.plannedTiming!, narrationSec: index === 7 ? 3 : 4 },
          sourcePageIds: [source.id], teachingBrief: { ...source.teachingBrief!, teachingPlan: {
            ...source.teachingBrief!.teachingPlan!, presentationContent: keyPoints,
          } } };
      });
      return { status: 'replanned', outlines: [pages[0], ...split], assessments: [] };
    });
    const prepared = vi.fn((pages: SceneOutline[]) => {
      expect(pages[0]).toEqual(retained);
      expect(pages.slice(1).flatMap((page) => page.keyPoints)).toEqual(pending.keyPoints);
      throw new Error('plan captured before page authoring');
    });
    await expect(generateClassroom(input, { preparedOutlines: [complete, pending],
      hasSceneContentCheckpoint: (page) => page.id === complete.id,
      onOutlinesPrepared: prepared,
    })).rejects.toThrow('plan captured before page authoring');
    expect(mocks.replan).toHaveBeenCalledOnce();
    expect(prepared).toHaveBeenCalledOnce();
    expect(mocks.ai).not.toHaveBeenCalled();
  });

  it('does not execute legacy capacity recovery after an authored compiler failure', async () => {
    const page = capacityPage('legacy-capacity');
    mocks.contentFailure.mockReturnValue({ category: 'page-capacity', detail: 'Indivisible complete teaching unit' });
    const loadSectionCapacityCheckpoint = vi.fn();
    const onSectionCapacityCheckpoint = vi.fn();
    await expect(generateClassroom(input, { preparedOutlines: [page], loadSectionCapacityCheckpoint, onSectionCapacityCheckpoint }))
      .rejects.toThrow('Indivisible complete teaching unit');
    expect(mocks.replan).not.toHaveBeenCalled();
    expect(loadSectionCapacityCheckpoint).not.toHaveBeenCalled();
    expect(onSectionCapacityCheckpoint).not.toHaveBeenCalled();
  });

  it('restores completed legacy content for unchanged prepared pages using exact old progression fingerprints', async () => {
    const prepared = Array.from({ length: 6 }, (_, index) => ({ ...capacityPage(`saved-body-${index}`, `saved-section-${index}`), order: index }));
    const confirmed = prepared.map((page) => ({ ...page, title: `原确认标题 ${page.id}` }));
    const store = capacityStageStore();
    mocks.ai.mockImplementation(async (system: string) => {
      if (system.includes('# Slide Content Generator')) return JSON.stringify(authoredContent);
      throw new Error('interrupt before narration');
    });
    await expect(generateClassroom(input, { preparedOutlines: prepared, ...store.callbacks })).rejects.toThrow('interrupt before narration');
    const legacy = new Map(store.stages);
    expect(legacy.size).toBe(6);
    mocks.ai.mockClear().mockImplementation(async (system: string) => {
      if (system.includes('# Slide Content Generator')) throw new Error('successful content must remain unchanged');
      return JSON.stringify(narration);
    });
    const resumed = await generateClassroom({ ...input, sceneOutlines: confirmed }, { preparedOutlines: prepared, ...store.callbacks });
    expect(resumed.scenes).toHaveLength(6);
    expect(mocks.replan).not.toHaveBeenCalled();
    expect(mocks.ai.mock.calls.some(([system]) => system.includes('# Slide Content Generator'))).toBe(false);
    for (const page of prepared) {
      const old = legacy.get(`${page.id}:content`)!;
      const current = store.stages.get(`${page.id}:content`)!;
      expect(current.outlineFingerprint).toBe(old.outlineFingerprint);
      expect(current.modelFingerprint).toBe(old.modelFingerprint);
      expect(current.payload).toEqual(old.payload);
      expect(current.inputFingerprint).not.toBe(old.inputFingerprint);
    }
  });

  it('does not follow a model page-count hint by commissioning a new page', async () => {
    const page = capacityPage('page-count-hint');
    mocks.contentFailure.mockReturnValue({ category: 'section-overload', requestedPageCount: 99, detail: 'Authored group needs 99 pages' });
    await expect(generateClassroom(input, { preparedOutlines: [page] })).rejects.toThrow('99 pages');
    expect(mocks.contentInput).toHaveBeenCalledOnce();
    expect(mocks.replan).not.toHaveBeenCalled();
    expect(mocks.persist).not.toHaveBeenCalled();
  });

  it('runs the source and timing adoption guard before the first content request', async () => {
    const validateReplannedOutlines = vi.fn().mockRejectedValue(new Error('source or timing adoption rejected'));
    await expect(generateClassroom(input, { preparedOutlines: [capacityPage('guarded')], validateReplannedOutlines }))
      .rejects.toThrow('source or timing adoption rejected');
    expect(validateReplannedOutlines).toHaveBeenCalledOnce();
    expect(mocks.ai).not.toHaveBeenCalled();
  });

  it('restores a completed checkpoint without content or action calls after its page audit passes', async () => {
    const saved = { ...outline, teachingToolPlan: [{ tool: 'whiteboard' as const, trigger: '讲解时', purpose: '显示推导', content: ['推导'], required: true }] };
    let returnedCheckpoint: Scene | undefined;
    const onOutlinesPrepared = vi.fn();
    const onSceneCompleted = vi.fn();
    const loadSceneCheckpoint = vi.fn((_outline: SceneOutline, _index: number, stageId: string) => {
      returnedCheckpoint = { id: 'completed-page', stageId, type: 'slide', title: outline.title, order: 0, content: { type: 'slide', canvas: { id: 'canvas', viewportSize: 1000, viewportRatio: 0.5625, elements: content.elements } }, actions: [{ id: 'saved-speech', type: 'speech', text: '已保存讲稿。' }], createdAt: 1, updatedAt: 1 } as unknown as Scene;
      return returnedCheckpoint;
    });
    const result = await generateClassroom(input, { preparedOutlines: [saved], loadSceneCheckpoint, onOutlinesPrepared, onSceneCompleted });
    expect(result.scenes[0]).toEqual(returnedCheckpoint);
    expect(result.assetContext.outlines[0]).toMatchObject({ id: outline.id, spatialParentId: 'saved-page', spatialBudget, targetDurationSec: 31 });
    expect(onOutlinesPrepared.mock.calls[0][0][0].spatialBudget).toEqual(spatialBudget);
    expect(loadSceneCheckpoint).toHaveBeenCalledOnce();
    expect(mocks.prepare).not.toHaveBeenCalled();
    expect(mocks.sketch).not.toHaveBeenCalled();
    expect(mocks.ai).not.toHaveBeenCalled();
    expect(onSceneCompleted).not.toHaveBeenCalled();
    expect(mocks.persist).toHaveBeenCalledOnce();
  });

  it.each(['page', 'stage', 'raw', 'changed-next-page', 'changed-budget', 'changed-model', 'incomplete-raw'] as const)(
    'promotes the finalized manuscript quiz without repurchasing its first draft (%s)', async (recovery) => {
      const first: SceneOutline = { ...outline, id: 'native-trial-teaching', order: 0,
        lectureSectionId: 'native-trial-section' };
      const quiz: SceneOutline = { id: 'native-trial-check', type: 'quiz', title: '试课小测',
        description: '检查抽样依据', keyPoints: ['识别抽样偏差'], order: 1,
        lectureSectionId: first.lectureSectionId, knowledgePointIds: ['sampling'],
        quizConfig: { questionCount: 2, questionCountRange: { min: 2, max: 4 },
          difficulty: 'medium', questionTypes: ['single'] },
        targetDurationSec: 36, estimatedDuration: 36,
        plannedTiming: { role: 'assessment', narrationSec: 16, learnerActivitySec: 19, transitionSec: 1 },
        timingPlan: { studentActivitySec: 19, transitionSec: 1, recommendedStudentActivitySec: 125 } as SceneOutline['timingPlan'],
        teachingBrief: { schemaVersion: 1, explanation: '', examples: [], conditions: [], evidence: [], assessmentFocus: '',
          manuscript: { sectionId: first.lectureSectionId!, segmentIds: ['canonical-trial'] } },
      };
      const next: SceneOutline = { ...outline, id: 'native-trial-next', title: '对照条件', order: 2,
        lectureSectionId: 'next-section' };
      const full = [first, quiz, next];
      const stages = capacityStageStore(), complete = completedPageStore(), raws = visualRawCheckpointStore();
      const attempts = new Map<string, number>();
      const savedSlide = (page: SceneOutline, stageId: string): Scene => ({
        id: `saved-${page.id}`, outlineId: page.id, stageId, type: 'slide', title: page.title, order: page.order,
        content: { type: 'slide', canvas: { id: `canvas-${page.id}`, viewportSize: 1000,
          viewportRatio: 0.5625, elements: content.elements } },
        actions: [{ id: `speech-${page.id}`, type: 'speech', text: '抽样方式决定谁能进入样本。',
          audioUrl: `/saved-${page.id}.mp3`, audioId: `audio-${page.id}` }], createdAt: 1, updatedAt: 1,
      } as Scene);
      const callbacks: GenerateClassroomOptions = { ...stages.callbacks, ...complete.callbacks, ...raws.callbacks,
        teachingManuscripts: [{ sectionId: first.lectureSectionId!, segments: [{ id: 'canonical-trial', text: '抽样方式决定谁能进入样本。' }] }],
        loadSceneCheckpoint: (page, index, stageId, model, fingerprint) => page.type === 'slide'
          ? savedSlide(page, stageId) : complete.callbacks.loadSceneCheckpoint(page, index, stageId, model, fingerprint),
        onSceneStageAttempt: (page, stage, count) => { attempts.set(`${page.id}:${stage}`, count); },
        loadSceneStageAttemptCount: (page, stage) => attempts.get(`${page.id}:${stage}`) ?? 0,
      };
      mocks.callContext.mockImplementation((call: AICallFn, context: CourseGenerationAiCallContext) => async (...args: Parameters<AICallFn>) => {
        if (context.attemptsStarted) throw new Error('already started; reuse its saved draft');
        await context.onAttemptStarting?.({ attempt: 0, totalAttempt: 1, queuedAt: 0, slotAcquiredAt: 0, queueMs: 0 });
        return call(...args);
      });
      mocks.ai.mockResolvedValue(JSON.stringify({
        questions: [1, 2, 3].map((id) => ({ id: `q-${id}`, type: 'single', question: `判断抽样依据${id}`,
          options: [{ value: 'a', label: '随机抽取' }, { value: 'b', label: '只问熟人' }], answer: 'a',
          knowledgePointIds: ['sampling'], analysis: '随机抽取让总体成员获得入样机会。' })),
        phaseNarration: [{ type: 'text', phase: 'intro', content: '请独立完成小测。' },
          { type: 'text', phase: 'review-guidance', content: '核对解析依据。' },
          { type: 'text', phase: 'handoff', content: '接下来学习对照条件。' }],
      }));
      const trial = await generateClassroom({ ...input, sceneOutlines: full }, {
        ...callbacks, preparedOutlines: full, generationOutlineIds: [first.id, quiz.id],
      });
      expect(mocks.ai).toHaveBeenCalledOnce();
      expect(trial.assetContext.outlines[1].quizConfig).toMatchObject({ questionCount: 3, generatedQuestionCount: 3 });
      const quizPage = complete.pages.get(quiz.id)!;
      for (const action of quizPage.scene.actions ?? []) if (action.type === 'speech' && action.text) {
        action.audioUrl = `/saved-${action.id}.mp3`; action.audioId = `audio-${action.id}`;
      }
      const paidQuiz = structuredClone(quizPage.scene);
      const originalRaw = structuredClone([...raws.raw]);
      if (recovery !== 'page') complete.pages.delete(quiz.id);
      if (recovery === 'raw' || recovery === 'incomplete-raw') {
        stages.stages.delete(`${quiz.id}:content`); stages.stages.delete(`${quiz.id}:actions`);
      }
      if (recovery === 'changed-model') {
        for (const stage of stages.stages.values()) if (stage.pageKey === quiz.id) stage.modelFingerprint = 'different-model';
        for (const raw of raws.raw.values()) if (raw.pageKey === quiz.id) raw.modelFingerprint = 'different-model';
      }
      if (recovery === 'incomplete-raw') for (const raw of raws.raw.values()) if (raw.pageKey === quiz.id) raw.complete = false;
      // Use the actual finalized outline, as promotion does; preparation may
      // recompute advice from its recorded three questions, never its real budget.
      const promoted = [first, { ...trial.assetContext.outlines[1], timingPlan: {
        ...trial.assetContext.outlines[1].timingPlan!, recommendedStudentActivitySec: 160,
      } }, recovery === 'changed-next-page' ? { ...next, id: 'different-next-page' } : next];
      if (recovery === 'changed-budget') promoted[1].plannedTiming = { ...promoted[1].plannedTiming!, learnerActivitySec: 20 };
      mocks.ai.mockClear();
      const generate = generateClassroom({ ...input, sceneOutlines: promoted }, {
        ...callbacks, preparedOutlines: promoted,
        completedTestLesson: { target: { sectionId: first.lectureSectionId!, sectionTitle: '试生成小节',
          sceneOutlineIds: [first.id, quiz.id], durationSeconds: 36 }, outlines: trial.assetContext.outlines,
          progression: trial.assetContext.narrationProgression },
      });
      if (recovery.startsWith('changed-')) await expect(generate).rejects.toThrow('already started');
      else if (recovery === 'incomplete-raw') await expect(generate).rejects.toThrow('截断');
      else {
        const restored = await generate;
        const restoredQuiz = restored.scenes.find((scene) => scene.outlineId === quiz.id)!;
        expect(restoredQuiz.content).toMatchObject(paidQuiz.content);
        if (restoredQuiz.content.type === 'quiz') {
          expect(restoredQuiz.content.questions.reduce((sum, question) => sum + (question.points ?? 0), 0)).toBe(100);
          expect(restoredQuiz.content.scoring?.courseTotal).toBe(100);
        }
        if (recovery === 'page') expect(restoredQuiz.actions).toEqual(paidQuiz.actions);
        expect(restored.scenes[0].actions).toEqual(trial.scenes[0].actions);
        expect([...raws.raw]).toEqual(originalRaw);
      }
      expect(mocks.ai).not.toHaveBeenCalled();
      expect(attempts.get(`${quiz.id}:content`)).toBe(1);
    },
  );

  it.each([false, true])('authors a section quiz with scope-only manuscript references and ordered waits (spoken=%s)', async (spoken) => {
    const first: SceneOutline = { ...outline, id: 'first-teaching', title: '抽样与偏差',
      order: 0, spatialParentId: 'first-teaching', lectureSectionId: 'section-a' };
    const check: SceneOutline = { id: 'section-a-check', type: 'quiz', title: '第一节 · 节末小测',
      description: '检验抽样依据', keyPoints: ['识别抽样偏差'], order: 1,
      lectureSectionId: 'section-a', knowledgePointIds: ['sampling'], quizConfig: { questionCount: 1, difficulty: 'medium', questionTypes: ['single'] }, timingPlan: { studentActivitySec: 80, transitionSec: 3 } as SceneOutline['timingPlan'] };
    if (spoken) check.teachingBrief = { schemaVersion: 1, explanation: '', examples: [], conditions: [], evidence: [], assessmentFocus: '',
      manuscript: { sectionId: 'section-a', segmentIds: ['canonical-a'] } };
    const next: SceneOutline = { ...outline, id: 'next-teaching', title: '实验中的对照条件',
      order: 2, spatialParentId: 'next-teaching', lectureSectionId: 'section-b' };
    const savedSlide = (saved: SceneOutline, stageId: string): Scene => ({
      id: `completed-${saved.id}`, stageId, outlineId: saved.id,
      type: 'slide', title: saved.title, order: saved.order,
      content: { type: 'slide', canvas: { id: `canvas-${saved.id}`, viewportSize: 1000,
        viewportRatio: 0.5625, elements: content.elements } },
      actions: [{ id: `speech-${saved.id}`, type: 'speech', text: saved.id === first.id
        ? '抽样方式决定谁有机会进入样本。' : '实验设计首先要控制其他因素。' }],
      createdAt: 1, updatedAt: 1,
    } as unknown as Scene);
    mocks.ai.mockImplementation(async (system: string) => {
      if (system.includes('# Quiz Narration Generator')) return JSON.stringify({ questions: [{ id: 'q1', type: 'single', question: '怎样降低抽样偏差？', options: [{ value: 'a', label: '随机抽取' }, { value: 'b', label: '只问熟人' }, { value: 'c', label: '只看主动答题者' }, { value: 'd', label: '只问同桌' }], answer: 'a', knowledgePointIds: ['sampling'], analysis: '随机抽取让总体成员获得入样机会。' }], phaseNarration: [
        { type: 'text', phase: 'intro', content: '刚才讨论了入样机会，现在独立完成几道题。' },
        { type: 'text', phase: 'review-guidance', content: '解析显示后，请核对推理依据，读完再确认理解。' },
        { type: 'text', phase: 'handoff', content: '入样判断之后，还要看怎样排除其他因素。' },
      ] });
      throw new Error(`Unexpected generation prompt: ${system.slice(0, 80)}`);
    });

    const result = await generateClassroom(input, {
      preparedOutlines: [first, check, next],
      teachingManuscripts: spoken ? [{ sectionId: 'section-a', segments: [{ id: 'canonical-a', text: '讲授正文不应替代测验三阶段口播。' }] }] : undefined,
      loadSceneCheckpoint: (saved, _index, stageId) => saved.type === 'slide' ? savedSlide(saved, stageId) : null,

    });

    const quizPrompt = mocks.ai.mock.calls.find(([system]) => system.includes('# Quiz Narration Generator'))?.[1] as string;
    expect(quizPrompt).toContain('抽样方式决定谁有机会进入样本。');
    expect(mocks.ai).toHaveBeenCalledOnce();
    expect(result.scenes.find((scene) => scene.outlineId === check.id)?.content).toMatchObject({ questions: [{ analysis: '随机抽取让总体成员获得入样机会。' }] });
    expect(quizPrompt).toContain('实验设计首先要控制其他因素。');
    const quizActions = result.scenes.find((scene) => scene.outlineId === check.id)?.actions ?? [];
    expect(quizActions.map((action) => action.type === 'speech'
      ? action.quizNarrationPhase || ('activityPausePurpose' in action ? action.activityPausePurpose : 'transition')
      : action.type)).toEqual([
      'intro', 'quiz-submit', 'review-guidance', 'quiz', 'handoff', 'transition',
    ]);
    expect(mocks.ai).toHaveBeenCalledTimes(1);
  });

  it('keeps compatibility conclusions out of the complete production quiz request and its narration wrapper', async () => {
    const unsupported = '兼容摘要：每个新任务都必须重新训练';
    const original = '可以复用已有模型处理新任务或新领域。';
    const first: SceneOutline = { ...outline, id: 'reference-teaching', title: '复用与任务', order: 0,
      spatialParentId: 'reference-teaching', lectureSectionId: 'reference-section', teachingUnitIds: ['reuse-unit'],
      teachingBrief: { schemaVersion: 1, designVersion: TEACHING_ENHANCEMENT_VERSION,
        explanation: unsupported, examples: [], conditions: [], evidence: [], assessmentFocus: unsupported,
        teachingPlan: { ...teachingPlan, takeaway: unsupported } } };
    const check: SceneOutline = { id: 'reference-quiz', type: 'quiz', title: '复用与任务小测', order: 1,
      lectureSectionId: 'reference-section', knowledgePointIds: ['reuse'], teachingObjective: unsupported,
      description: unsupported, keyPoints: [unsupported],
      quizConfig: { questionCount: 1, difficulty: 'medium', questionTypes: ['single'] },
      teachingBrief: { schemaVersion: 1, explanation: unsupported, examples: [], conditions: [unsupported], evidence: [],
        assessmentFocus: unsupported,
        sharedContext: { ...sharedContext, learningPurpose: unsupported, conceptBoundaries: [unsupported] },
        understandingCriteria: { goalSource: 'references', goals: [unsupported], answerEssentials: [unsupported],
          misconceptions: [unsupported], supportingUnitIds: ['reuse-unit'], basis: [{ id: 'reuse-ability', goal: unsupported,
            operation: 'identify', answerRelation: 'source-statement', nodeIds: ['reuse-node'],
            claimRefs: [{ knowledgePointId: 'reuse', claimId: 'source' }] }] },
        authoring: { nodes: [{ id: 'reuse-node', kind: 'concept', provenance: 'course-source',
          content: original, knowledgePointIds: ['reuse'], prerequisiteNodeIds: [], quoteDuties: [],
          claimRefs: [{ knowledgePointId: 'reuse', claimId: 'source' }] }], examplePlans: [],
          knowledge: [{ knowledgePointId: 'reuse', authoring: { claims: [{ id: 'source', kind: 'textbook', text: original,
            sources: [] }], examples: [], exampleCoverage: [] } }] } } };
    const completed = (saved: SceneOutline, stageId: string): Scene => ({
      id: 'completed-reference-page', stageId, outlineId: saved.id, type: 'slide', title: saved.title, order: saved.order,
      content: { type: 'slide', canvas: { id: 'reference-canvas', viewportSize: 1000, viewportRatio: 0.5625, elements: content.elements } },
      actions: [{ id: 'reference-speech', type: 'speech', text: original }], createdAt: 1, updatedAt: 1,
    } as unknown as Scene);
    mocks.ai.mockImplementation(async (system: string) => {
      if (!system.includes('# Quiz Narration Generator')) throw new Error('Unexpected additional generation');
      return JSON.stringify({ questions: [{ id: 'q1', type: 'single', question: '哪项符合所讲复用范围？',
        options: [{ value: 'A', label: '新任务或新领域' }, { value: 'B', label: '只限原来相同数据' }], answer: 'A',
        knowledgePointIds: ['reuse'], analysis: '保留所讲原文的或关系。' }], phaseNarration: [
        { type: 'text', phase: 'intro', content: '请独立判断复用范围。' },
        { type: 'text', phase: 'review-guidance', content: '提交后核对解析中的条件。' },
        { type: 'text', phase: 'handoff', content: '带着这一认识继续应用。' },
      ] });
    });
    const result = await generateClassroom(input, { preparedOutlines: [first, check],
      loadSceneCheckpoint: (saved, _index, stageId) => saved.type === 'slide' ? completed(saved, stageId) : null });
    expect(mocks.ai).toHaveBeenCalledOnce();
    const request = mocks.ai.mock.calls[0][1] as string;
    expect(request).toContain('已完成讲授内容');
    expect(request).toContain(original);
    expect(request).toContain('"operation":"identify"');
    expect(request).not.toContain(unsupported);
    expect(request).not.toContain('"answerAuthority":');
    expect(request).not.toContain('"answerEssentials":');
    expect(request).not.toContain('"misconceptions":');
    expect(result.scenes.find((scene) => scene.outlineId === check.id)?.content).toMatchObject({ questions: [{ answer: ['A'] }] });
  });

  it('keeps the full formal outline as page input while generating only the requested test lesson pages', async () => {
    const second = { ...outline, id: 'saved-page--spatial-2', title: '第二个正式页面', order: 1 };
    const prepared = [outline, second];
    const checkpoint = (savedOutline: SceneOutline, stageId: string): Scene => ({
      id: `completed-${savedOutline.id}`,
      stageId,
      outlineId: savedOutline.id,
      type: 'slide',
      title: savedOutline.title,
      order: savedOutline.order,
      content: { type: 'slide', canvas: { id: `canvas-${savedOutline.id}`, viewportSize: 1000, viewportRatio: 0.5625, elements: content.elements } },
      actions: [{ id: 'saved-speech', type: 'speech', text: '已保存讲稿。' }],
      createdAt: 1,
      updatedAt: 1,
    } as unknown as Scene);
    const testFingerprints = new Map<string, string | undefined>();
    const formalFingerprints = new Map<string, string | undefined>();
    const onOutlinesPrepared = vi.fn();

    const testResult = await generateClassroom(input, {
      preparedOutlines: prepared,
      generationOutlineIds: [second.id],
      onOutlinesPrepared,
      loadSceneCheckpoint: (savedOutline, _index, stageId, _model, inputFingerprint) => {
        testFingerprints.set(savedOutline.id, inputFingerprint);
        return checkpoint(savedOutline, stageId);
      },
    });
    const formalResult = await generateClassroom(input, {
      preparedOutlines: prepared,
      loadSceneCheckpoint: (savedOutline, _index, stageId, _model, inputFingerprint) => {
        formalFingerprints.set(savedOutline.id, inputFingerprint);
        return checkpoint(savedOutline, stageId);
      },
    });

    expect(onOutlinesPrepared.mock.calls[0][0].map((item: SceneOutline) => item.id)).toEqual(prepared.map((item) => item.id));
    expect(testResult.assetContext.outlines.map((item) => item.id)).toEqual([second.id]);
    expect(formalResult.assetContext.outlines.map((item) => item.id)).toEqual(prepared.map((item) => item.id));
    expect(testFingerprints.get(second.id)).toBe(formalFingerprints.get(second.id));
    expect(mocks.ai).not.toHaveBeenCalled();
  });

  it('generates and resumes every adopted source-page sibling in the test lesson', async () => {
    const first: SceneOutline = { ...outline, id: 'source-page', spatialParentId: undefined,
      lectureSectionId: 'selected-section', sourcePageIds: ['source-page'], sectionPlanVersion: 'plan-v1' };
    const process: SceneOutline = { ...first, id: 'source-page--capacity-2', title: '完整流程', order: 1 };
    const other: SceneOutline = { ...first, id: 'other-page', sourcePageIds: ['other-page'],
      lectureSectionId: 'other-section', order: 2 };
    const prepared = [first, process, other];
    const savedScene = (page: SceneOutline, stageId: string): Scene => ({
      id: `completed-${page.id}`, stageId, outlineId: page.id, type: 'slide',
      title: page.title, order: page.order,
      content: { type: 'slide', canvas: { id: `canvas-${page.id}`, viewportSize: 1000,
        viewportRatio: 0.5625, elements: content.elements } },
      actions: [{ id: `speech-${page.id}`, type: 'speech', text: '已保存的完整讲授。' }],
      createdAt: 1, updatedAt: 1,
    } as unknown as Scene);
    const selected = resolveGenerationOutlineSelection(prepared, ['source-page'])!;
    const loadSceneCheckpoint = vi.fn((page: SceneOutline, _index: number, stageId: string) => savedScene(page, stageId));
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const result = await generateClassroom(input, { preparedOutlines: prepared,
        generationOutlineIds: ['source-page'], loadSceneCheckpoint });
      expect(result.assetContext.outlines.map((page) => page.id)).toEqual([first.id, process.id]);
      expect(result.scenes.map((scene) => scene.outlineId)).toEqual([first.id, process.id]);
      expect(hasCompleteGenerationOutlineCoverage(selected, result.assetContext.outlines)).toBe(true);
    }
    expect(hasCompleteGenerationOutlineCoverage(selected, [first])).toBe(false);
    expect(hasCompleteGenerationOutlineCoverage(selected, [{ ...process, spatialParentId: first.id }])).toBe(false);
    expect(hasCompleteGenerationOutlineCoverage(selected, [first, { ...process, sectionPlanVersion: 'old-plan' }])).toBe(false);
    expect(resolveGenerationOutlineSelection([first, { ...process, sourcePageIds: ['source-page', 'other-page'] }], ['source-page'])).toBeNull();
    expect(loadSceneCheckpoint.mock.calls.map(([page]) => page.id)).toEqual([first.id, process.id, first.id, process.id]);
    expect(mocks.ai).not.toHaveBeenCalled();
  });

  it('authors legacy knowledge page 1 from its existing outline without a missing-design quality gate', async () => {
    const page: SceneOutline = { ...outline, id: 'missing-design-1', generationPurpose: 'knowledge-teaching', lectureSectionId: 'missing' };
    mocks.ai.mockImplementation(async (system: string) => system.includes('# Slide Content Generator')
      ? JSON.stringify(authoredContent) : JSON.stringify(narration));
    const result = await generateClassroom(input, { preparedOutlines: [page] });
    expect(result.scenes).toHaveLength(1);
    expect(mocks.ai).toHaveBeenCalledTimes(2);
    expect(mocks.prepare).not.toHaveBeenCalled();
  });

  it.each([undefined, 'natural-teacher-speech-v2'])('invalidates knowledge checkpoints carrying old narration policy %s', async (legacyPolicy) => {
    const enhancedOutline: SceneOutline = {
      ...outline,
      generationPurpose: 'knowledge-teaching',
      audience: 'student',
      teachingBrief: {
        schemaVersion: 1,
        designVersion: TEACHING_ENHANCEMENT_VERSION,
        sharedContext,
        teachingPlan,
        explanation: '证据支持结论，语言流畅不能证明事实正确。',
        examples: ['核对一个具体年份。'],
        conditions: ['同源转载不是独立来源。'],
        evidence: [],
        assessmentFocus: '说明核验步骤和理由。',
      },
    };
    const legacyCheckpoint = {
      narrationRevision: legacyPolicy,
      id: 'legacy-first-draft',
      stageId: 'old-stage',
      outlineId: enhancedOutline.id,
      type: 'slide',
      title: enhancedOutline.title,
      order: 0,
      content: {
        type: 'slide',
        canvas: {
          id: 'legacy-canvas', viewportSize: 1000, viewportRatio: 0.5625,
          elements: content.elements,
        },
      },
      actions: [{ id: 'legacy-speech', type: 'speech', text: '首遍讲稿。' }],
      createdAt: 1,
      updatedAt: 1,
    } as unknown as Scene;
    mocks.ai.mockImplementation(async (system: string) => {
      if (system.includes('# Slide Content Generator')) return JSON.stringify(authoredContent);
      if (system.includes('Slide Action Generator') || system === 'Section teaching narration') return JSON.stringify(narration);
      throw new Error(`Unexpected generation prompt: ${system.slice(0, 80)}`);
    });

    const result = await generateClassroom(input, {
      preparedOutlines: [enhancedOutline],
      loadSceneCheckpoint: () => legacyCheckpoint,
    });

    expect(mocks.ai).toHaveBeenCalledTimes(2);
    expect(mocks.ai.mock.calls.some(([system]) => system.includes('中文课堂讲稿编辑'))).toBe(false);
    expect(result.scenes[0]?.id).not.toBe('legacy-first-draft');
    expect(result.scenes[0]?.narrationRevision).toBe(COURSE_GENERATION_POLICY_VERSION);
  });

  it('restores a structurally complete slide without running layout review', async () => {
    const themedOutline: SceneOutline = {
      ...outline,
      generationPurpose: 'knowledge-teaching',
      courseVisualDirection: 'stale warm palette',
    };
    mocks.density
      .mockReturnValueOnce({
        issues: ['可见教学文字过少'],
        visibleTextCharacters: 5,
        verticalSpan: 80,
        underrepresentedKeyPoints: [{ keyPoint: '证据', coverage: 0 }],
        contentAreaUtilization: 0.2,
        maxBlankBand: 300,
        hasDeepBlueTitle: false,
        hasSubtitle: false,
        semanticStructureRequired: false,
        semanticStructures: [],
        paletteDeviationCount: 0,
      });
    mocks.layout.mockResolvedValueOnce({
      status: 'checked',
      issues: ['slide contains no elements'],
    });
    mocks.ai.mockImplementation(async (system: string) => {
      if (system.includes('课程小节的教学设计师')) {
        return JSON.stringify({ sharedContext, pages: [{
          outlineId: themedOutline.id,
          explanation: '解释两个概念之间的证据关系。',
          examples: ['用一个具体判断任务逐步说明。'],
          conditions: ['结论只能落在已有证据范围内。'],
          assessmentFocus: '说明判断和理由。',
          evidenceQuotes: [],
          teachingPlan,
        }] });
      }
      if (system.includes('# Slide Content Generator')) return JSON.stringify(authoredContent);
      if (system.includes('Slide Action Generator') || system === 'Section teaching narration') return JSON.stringify(narration);
      throw new Error(`Unexpected generation prompt: ${system.slice(0, 80)}`);
    });
    const checkpoint = {
      id: 'sparse-checkpoint',
      stageId: 'old-stage',
      outlineId: themedOutline.id,
      type: 'slide',
      title: themedOutline.title,
      order: 0,
      content: {
        type: 'slide',
        canvas: {
          id: 'sparse-canvas',
          viewportSize: 1000,
          viewportRatio: 0.5625,
          theme: {
            backgroundColor: '#FFF5E6',
            themeColors: ['#8E44AD'],
            fontColor: '#333333',
            fontName: 'Other',
          },
          background: { type: 'solid', color: '#FFF5E6' },
          elements: content.elements,
        },
      },
      actions: [{ id: 'saved-speech', type: 'speech', text: '已保存讲稿。' }],
      narrationRevision: COURSE_GENERATION_POLICY_VERSION,
      createdAt: 1,
      updatedAt: 1,
    } as unknown as Scene;

    const result = await generateClassroom(input, {
      preparedOutlines: [themedOutline],
      loadSceneCheckpoint: () => checkpoint,
    });

    expect(mocks.ai).not.toHaveBeenCalled();
    expect(result.scenes[0]?.id).toBe('sparse-checkpoint');
    expect(mocks.review).not.toHaveBeenCalled();
    expect(mocks.layout).not.toHaveBeenCalled();
    expect(mocks.density).not.toHaveBeenCalled();
    expect(result.qualityReport).toMatchObject({ status: 'not-checked', disposition: 'ready' });
  });

  it('reuses a completed checkpoint when only density heuristics remain', async () => {
    mocks.density.mockReturnValueOnce({
      issues: ['关键教学点可见覆盖率仅 80.0%，存在 1 条未完整可见的已确认要点'],
      visibleTextCharacters: 170,
      verticalSpan: 360,
      underrepresentedKeyPoints: [{ keyPoint: '证据', coverage: 0.2 }],
      contentAreaUtilization: 0.91,
      maxBlankBand: 20,
      hasDeepBlueTitle: true,
      hasSubtitle: true,
      semanticStructureRequired: false,
      semanticStructures: ['grouped-shapes'],
      semanticStructureSatisfied: true,
      paletteDeviationCount: 0,
      elementCount: 8,
      semanticElementCount: 2,
    });
    const checkpoint = {
      id: 'density-warning-checkpoint',
      stageId: 'old-stage',
      outlineId: outline.id,
      type: 'slide',
      title: outline.title,
      order: 0,
      content: {
        type: 'slide',
        canvas: {
          id: 'saved-canvas',
          viewportSize: 1000,
          viewportRatio: 0.5625,
          elements: content.elements,
        },
      },
      actions: [{ id: 'saved-speech', type: 'speech', text: '已保存讲稿。' }],
      createdAt: 1,
      updatedAt: 1,
    } as unknown as Scene;

    const result = await generateClassroom(input, {
      preparedOutlines: [outline],
      loadSceneCheckpoint: (_saved, _index, stageId) => ({ ...checkpoint, stageId }),
    });

    expect(mocks.ai).not.toHaveBeenCalled();
    expect(mocks.review).not.toHaveBeenCalled();
    expect(result.scenes[0]?.id).toBe('density-warning-checkpoint');
    expect(mocks.density).not.toHaveBeenCalled();
    expect(result.qualityReport).toMatchObject({ status: 'not-checked', disposition: 'ready' });
  });

  it('ignores the saved legacy spatial plan and uses the official prompt once', async () => {
    mocks.ai.mockResolvedValueOnce(JSON.stringify(authoredContent)).mockResolvedValueOnce(JSON.stringify(narration));
    const onSceneCompleted = vi.fn();
    const result = await generateClassroom(input, { preparedOutlines: [outline], loadSceneCheckpoint: () => null, onSceneCompleted });
    expect(mocks.prepare).not.toHaveBeenCalled();
    expect(mocks.sketch).not.toHaveBeenCalled();
    expect(mocks.ai).toHaveBeenCalledTimes(2);
    expect(mocks.ai.mock.calls[0][0]).toContain('# Slide Content Generator');
    expect(mocks.ai.mock.calls[0][1]).not.toContain('browser-renderer-fonts-v1');
    expect(mocks.ai.mock.calls[0][1]).not.toContain('Course-wide visual theme contract');
    expect(mocks.ai.mock.calls[0][2]).toBeUndefined();
    expect(mocks.review).not.toHaveBeenCalled();
    expect(result.scenes[0].content.type).toBe('slide');
    if (result.scenes[0].content.type !== 'slide') throw new Error('Expected a slide');
    const elements = result.scenes[0].content.canvas.elements;
    expect(elements).toHaveLength(authoredContent.elements.length);
    expect(elements.filter((element) => element.type === 'text').map((element) => element.content).join('')).toContain('首遍证据');
    expect(elements.map((element) => [element.type, element.left, element.top, element.width, 'height' in element ? element.height : undefined])).toEqual(
      authoredContent.elements.map((element) => [element.type, element.left, element.top, element.width, element.height]),
    );
    expect(elements.find((element) => element.type === 'shape')).toMatchObject({ fill: '#eff6ff' });
    expect(elements.filter((element) => element.type === 'text').map((element) => element.content).join('')).toContain('<strong');
    expect(elements.filter((element) => element.type === 'text').map((element) => element.content).join('')).toContain('#1e3a8a');
    expect(result.scenes[0].actions).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'speech', text: expect.stringContaining('短讲稿。') })]));
    expect(onSceneCompleted).toHaveBeenCalledOnce();
    expect(mocks.persist).toHaveBeenCalledOnce();
  });

  it('waits for the slide response before writing section narration', async () => {
    const knowledgeOutline: SceneOutline = {
      ...outline, generationPurpose: 'knowledge-teaching',
      teachingBrief: {
        schemaVersion: 1, designVersion: TEACHING_ENHANCEMENT_VERSION, sharedContext, teachingPlan,
        explanation: '证据支持结论。', examples: [], conditions: [], evidence: [], assessmentFocus: '说明判断理由。',
      },
    };
    let finishSlide!: (value: string) => void;
    const slideResponse = new Promise<string>((resolve) => { finishSlide = resolve; });
    mocks.ai.mockImplementation(async (system: string) => {
      if (system.includes('# Slide Content Generator')) return slideResponse;
      if (system === 'Section teaching narration') return JSON.stringify(narration);
      throw new Error(`Unexpected generation prompt: ${system.slice(0, 80)}`);
    });
    const pending = generateClassroom(input, { preparedOutlines: [knowledgeOutline] });
    await vi.waitFor(() => expect(mocks.ai.mock.calls.some(([system]) => system.includes('# Slide Content Generator'))).toBe(true));
    expect(mocks.ai.mock.calls.some(([system]) => system === 'Section teaching narration')).toBe(false);
    finishSlide(JSON.stringify(authoredContent));
    const result = await pending;
    expect(mocks.ai).toHaveBeenCalledTimes(2);
    expect(mocks.ai.mock.calls.some(([system]) => system === 'Section teaching narration')).toBe(true);
    expect(mocks.ai.mock.calls.some(([system]) => system.includes('Slide Action Generator'))).toBe(false);
    expect(result.scenes[0]?.actions?.some((action) => action.type === 'speech' && action.text.includes('短讲稿。'))).toBe(true);
  });

  it('resumes after independent narration failure without regenerating completed content', async () => {
    const resumableOutline: SceneOutline = {
      ...outline,
      generationPurpose: 'knowledge-teaching',
      teachingBrief: {
        schemaVersion: 1,
        designVersion: TEACHING_ENHANCEMENT_VERSION,
        sharedContext,
        teachingPlan,
        explanation: '语言流畅不能单独证明事实正确，需要核对独立来源。',
        examples: ['标出事实主张，再逐项核对原始资料。'],
        conditions: ['同源转载不能当作多个独立来源。'],
        evidence: [],
        assessmentFocus: '说明核验步骤和理由。',
      },
      timingPlan: {
        unit: 'cjk-char', targetUnits: 120, minUnits: 100, maxUnits: 140,
      } as NonNullable<SceneOutline['timingPlan']>,
    };
    const stages = new Map<string, unknown>();
    let narrationAvailable = false;
    mocks.ai.mockImplementation(async (system: string) => {
      if (system.includes('# Slide Content Generator')) return JSON.stringify(authoredContent);
      if (system === 'Section teaching narration') {
        if (!narrationAvailable) throw Object.assign(new Error('Receive batching backend response failed'), { code: 'InternalError' });
        return JSON.stringify([{ type: 'text', content: '判断信息是否可靠，要回到独立来源核对事实、证据和适用条件。' }]);
      }
      throw new Error(`Unexpected generation prompt: ${system.slice(0, 80)}`);
    });
    const onProgress = vi.fn();
    const callbacks = {
      preparedOutlines: [resumableOutline],
      loadSceneCheckpoint: () => null,
      onProgress,
      loadSceneStageCheckpoint: (_saved: SceneOutline, stage: string) => stages.get(stage) ?? null,
      onSceneStageCompleted: async (
        _saved: SceneOutline,
        stage: string,
        payload: unknown,
      ) => { stages.set(stage, payload); },
    };

    await expect(generateClassroom(input, callbacks)).rejects.toThrow(/batching backend/);
    expect([...stages.keys()]).toEqual(['content']);
    expect(mocks.ai).toHaveBeenCalledTimes(2);
    expect(mocks.review).not.toHaveBeenCalled();
    expect(mocks.persist).not.toHaveBeenCalled();
    const failedNarration = [...onProgress.mock.calls]
      .reverse()
      .map(([progress]) => progress)
      .find((progress) => progress.stageProgress?.some((stage: { stage: string; failedPages: unknown[] }) => stage.stage === 'narration' && stage.failedPages.length > 0));
    expect(failedNarration?.stageProgress).toEqual(expect.arrayContaining([
      expect.objectContaining({ stage: 'content', completedPages: [1] }),
      expect.objectContaining({ stage: 'narration', failedPages: [expect.objectContaining({ index: 1 })] }),
    ]));

    narrationAvailable = true;
    const result = await generateClassroom(input, callbacks);

    expect(mocks.ai).toHaveBeenCalledTimes(3);
    expect(mocks.ai.mock.calls.filter(([system]) => system.includes('# Slide Content Generator'))).toHaveLength(1);
    expect(mocks.ai.mock.calls.filter(([system]) => system.includes('Slide Action Generator'))).toHaveLength(0);
    expect(mocks.review).not.toHaveBeenCalled();
    expect(stages.has('narration')).toBe(true);
    expect(mocks.narrationInput.mock.calls.at(-1)![0].sourceAuthoringPageIds).toBeUndefined();
    expect(result.scenes[0]?.actions).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: 'speech',
        text: expect.stringContaining('独立来源'),
      }),
    ]));
  });

  it('authors legacy knowledge page 2 from its existing outline without a missing-design quality gate', async () => {
    const page: SceneOutline = { ...outline, id: 'missing-design-2', generationPurpose: 'knowledge-teaching', lectureSectionId: 'missing' };
    mocks.ai.mockImplementation(async (system: string) => system.includes('# Slide Content Generator')
      ? JSON.stringify(authoredContent) : JSON.stringify(narration));
    const result = await generateClassroom(input, { preparedOutlines: [page] });
    expect(result.scenes).toHaveLength(1);
    expect(mocks.ai).toHaveBeenCalledTimes(2);
    expect(mocks.prepare).not.toHaveBeenCalled();
  });

  it('authors legacy knowledge page 3 from its existing outline without a missing-design quality gate', async () => {
    const page: SceneOutline = { ...outline, id: 'missing-design-3', generationPurpose: 'knowledge-teaching', lectureSectionId: 'missing' };
    mocks.ai.mockImplementation(async (system: string) => system.includes('# Slide Content Generator')
      ? JSON.stringify(authoredContent) : JSON.stringify(narration));
    const result = await generateClassroom(input, { preparedOutlines: [page] });
    expect(result.scenes).toHaveLength(1);
    expect(mocks.ai).toHaveBeenCalledTimes(2);
    expect(mocks.prepare).not.toHaveBeenCalled();
  });

  it('preserves playable first drafts and records rendered and compiled quality problems', async () => {
    mocks.layout.mockResolvedValue({ status: 'checked', issues: ['正文越界'], findings: [{
      id: 'page:overflow', title: '正文越界', evidence: '正文延伸到画布外', elementId: 'native-evidence',
    }] });
    mocks.compiledContinuation.mockImplementation((generated: GeneratedSlideContent) => ({ ...generated,
      qualityDiagnostics: ['一个展示引用未完整呈现'],
    }));
    const originalText = '同学们好，欢迎来到今天的课堂。这一页的核心观点是核验信息。';
    mocks.ai.mockResolvedValueOnce(JSON.stringify(authoredContent)).mockResolvedValueOnce(JSON.stringify([
      { type: 'text', content: originalText },
    ]));

    const result = await generateClassroom(input, {
      preparedOutlines: [outline],
      loadSceneCheckpoint: () => null,
    });

    expect(mocks.ai).toHaveBeenCalledTimes(2);
    expect(mocks.ai.mock.calls.some(([system]) => system.includes('中文课堂讲稿编辑'))).toBe(false);
    expect(result.scenes[0].actions).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'speech', text: expect.stringContaining(originalText) }),
    ]));
    expect(result.scenes[0]!.actions?.find((action) => action.type === 'speech')).toMatchObject({
      type: 'speech', text: originalText,
    });
    expect(result.qualityReport.warnings).toEqual(expect.arrayContaining([
      expect.stringContaining('正文越界'), expect.stringContaining('一个展示引用未完整呈现'),
    ]));
    expect(mocks.persist).toHaveBeenCalledOnce();
  });

  it('resolves the teacher-selected model once and reuses it for every authoring call', async () => {
    mocks.resolve.mockResolvedValue({
      model: {},
      modelInfo: { capabilities: { vision: true }, outputWindow: 393_216 },
      modelString: 'deepseek:teacher-selected',
      providerId: 'deepseek',
      apiKey: 'test',
    });
    mocks.ai.mockResolvedValueOnce(JSON.stringify(authoredContent)).mockResolvedValueOnce(JSON.stringify(narration));
    await generateClassroom({ ...input, generationModelString: 'deepseek:teacher-selected' }, {
      preparedOutlines: [outline],
      loadSceneCheckpoint: () => null,
    });
    expect(mocks.resolve).toHaveBeenCalledTimes(1);
    expect(mocks.resolve).toHaveBeenCalledWith({ modelString: 'deepseek:teacher-selected' });
    expect(mocks.ai).toHaveBeenCalledTimes(2);
    const interactiveCall = mocks.createAiCall.mock.calls.find(([options]) => (
      (options as { source?: string }).source === 'generate-classroom-interactive'
    ));
    expect(interactiveCall?.[0]).toEqual(expect.objectContaining({
      source: 'generate-classroom-interactive',
      timeoutMs: 600_000,
      maxRetries: 1,
      streamResponse: true,
    }));
    for (const source of [
      'generate-classroom',
    ]) {
      const structuredCall = mocks.createAiCall.mock.calls.find(([options]) => (
        (options as { source?: string }).source === source
      ));
      expect(structuredCall?.[0]).toEqual(expect.objectContaining({
        source,
        timeoutMs: 600_000,
        outputBudget: expect.any(Function),
        maxRetries: 1,
      }));
      expect((structuredCall?.[0] as { streamResponse?: boolean }).streamResponse).toBe(true);
    }
    const selectedModel = mocks.createAiCall.mock.calls[0]?.[0]?.model;
    expect(mocks.createAiCall.mock.calls.slice(0, 4).every(([options]) => options.model === selectedModel))
      .toBe(true);
  });

  it('does not run layout review after a structurally usable first draft', async () => {
    mocks.review.mockImplementationOnce(async (options: { content: typeof content; regenerate?: unknown }) => {
      expect(options.regenerate).toBeTypeOf('function');
      await expect((options.regenerate as () => Promise<null>)()).resolves.toBeNull();
      return {
        content: options.content,
        initialAudit: { status: 'checked', issues: ['text overlaps the diagram'] },
        finalAudit: { status: 'checked', issues: ['text overlaps the diagram'] },
        repairAttempted: false,
        adopted: 'first-draft',
        initialKnowledgeCoverage: 1,
        finalKnowledgeCoverage: 1,
        initialDensityIssues: ['普通讲授页可见教学文字低于基线'],
        finalDensityIssues: ['普通讲授页可见教学文字低于基线'],
      };
    });
    mocks.ai.mockResolvedValueOnce(JSON.stringify(authoredContent)).mockResolvedValueOnce(JSON.stringify(narration));

    const result = await generateClassroom({ ...input, generationModelString: 'deepseek:teacher-selected' }, {
      preparedOutlines: [outline],
      loadSceneCheckpoint: () => null,
    });

    expect(mocks.resolve).toHaveBeenCalledOnce();
    expect(mocks.ai).toHaveBeenCalledTimes(2);
    expect(mocks.ai.mock.calls.some(([, user]) => user.includes('## EDIT MODE'))).toBe(false);
    expect(mocks.review).not.toHaveBeenCalled();
    expect(result.qualityReport).toMatchObject({ status: 'not-checked', disposition: 'ready' });
    expect(mocks.persist).toHaveBeenCalledOnce();
  });

  it('keeps the official first draft without invoking an unavailable audit', async () => {
    mocks.review.mockImplementationOnce(async ({ content: firstDraft }: { content: typeof content }) => ({
      content: firstDraft,
      initialAudit: { status: 'unavailable', issues: [], reason: 'chromium missing' },
      finalAudit: { status: 'unavailable', issues: [], reason: 'chromium missing' },
      repairAttempted: false,
      adopted: 'first-draft',
      initialKnowledgeCoverage: 1,
      finalKnowledgeCoverage: 1,
      initialDensityIssues: [],
      finalDensityIssues: [],
    }));
    mocks.ai.mockResolvedValueOnce(JSON.stringify(authoredContent)).mockResolvedValueOnce(JSON.stringify(narration));

    const result = await generateClassroom(input, { preparedOutlines: [outline] });

    expect(mocks.ai).toHaveBeenCalledTimes(2);
    expect(result.qualityReport).toMatchObject({
      generationMethod: 'classic-one-click',
      generationModelString: 'test-model',
      status: 'not-checked',
      disposition: 'ready',
    });
    expect(mocks.review).not.toHaveBeenCalled();
  });

  it('keeps a parseable narration draft without a language rewrite call', async () => {
    mocks.ai
      .mockResolvedValueOnce(JSON.stringify(authoredContent))
      .mockResolvedValueOnce(JSON.stringify([{
        type: 'text',
        content: 'Today we will explain how evidence changes the conclusion of this example.',
      }]))
      .mockResolvedValueOnce(JSON.stringify([{
        type: 'text',
        content: '这一页先明确证据与结论的关系，再用具体例子检验这个判断。',
      }]));

    const result = await generateClassroom(input, {
      preparedOutlines: [outline],
      loadSceneCheckpoint: () => null,
    });

    expect(mocks.ai).toHaveBeenCalledTimes(2);
    expect(result.scenes[0].actions).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: 'speech',
        text: expect.stringContaining('Today we will explain'),
      }),
    ]));
  });

  it('does not invoke the obsolete spatial sketch browser', async () => {
    mocks.sketch.mockRejectedValue(Object.assign(new Error('browser page crashed'), { code: 'SPATIAL_MEASUREMENT_UNAVAILABLE' }));
    mocks.ai.mockResolvedValueOnce(JSON.stringify(authoredContent)).mockResolvedValueOnce(JSON.stringify(narration));
    const result = await generateClassroom(input, { preparedOutlines: [outline] });
    expect(result.scenes).toHaveLength(1);
    expect(mocks.ai.mock.calls[0][2]).toBeUndefined();
    expect(mocks.sketch).not.toHaveBeenCalled();
    expect(mocks.ai).toHaveBeenCalledTimes(2);
    expect(mocks.persist).toHaveBeenCalledOnce();
  });

  it('keeps an already completed page checkpoint and stops at the next malformed first draft', async () => {
    mocks.ai
      .mockResolvedValueOnce(JSON.stringify(authoredContent))
      .mockResolvedValueOnce(JSON.stringify(narration))
      .mockResolvedValueOnce('{"invalid":true}')
      .mockResolvedValueOnce('{"invalid":true}');
    const onSceneCompleted = vi.fn();
    await expect(generateClassroom(input, { preparedOutlines: [outline, { ...outline, id: 'invalid-page', order: 1 }], onSceneCompleted })).rejects.toThrow();
    expect(mocks.ai).toHaveBeenCalledTimes(3);
    const failedPagePrompts = mocks.ai.mock.calls.filter(([system]) => system.includes('# Slide Content Generator')).slice(1);
    expect(failedPagePrompts).toHaveLength(1);
    expect(failedPagePrompts[0]?.[1]).not.toContain('上一次页面草稿的自动校验结果');
    expect(onSceneCompleted).toHaveBeenCalledOnce();
    expect(onSceneCompleted.mock.calls[0][0].id).toBe(outline.id);
    expect(mocks.persist).not.toHaveBeenCalled();
    expect(mocks.prepare).not.toHaveBeenCalled();
  });

  it('preserves a collision draft with diagnostics and completes without an automatic layout rewrite', async () => {
    mocks.ai.mockImplementation(async (system: string) => system.includes('# Slide Content Generator')
      ? JSON.stringify(authoredContent) : JSON.stringify(narration));
    mocks.layout.mockResolvedValue({ status: 'checked', findings: [{ id: 'body:collision-text', title: '文字重叠', evidence: '同一行相互覆盖' }] });
    const onStageAuthoringResponse = vi.fn();
    const onSceneStageCompleted = vi.fn();
    const result = await generateClassroom(input, { preparedOutlines: [outline], onStageAuthoringResponse, onSceneStageCompleted });
    expect(result.scenes).toHaveLength(1);
    expect(result.qualityReport.warnings).toEqual([expect.stringContaining('文字重叠')]);
    expect(mocks.ai).toHaveBeenCalledTimes(2);
    expect(onStageAuthoringResponse).toHaveBeenCalledTimes(2);
    expect(onSceneStageCompleted.mock.calls.some(([, stage]) => stage === 'content')).toBe(true);
  });

  it('saves every first-response continuation before one section narration call while conserving time and supporting resume', async () => {
    const page = capacityPage('compiled-parent');
    const store = capacityStageStore();
    const complete = completedPageStore();
    const marker = '续页完整教学条件与解释';
    mocks.ai.mockImplementation(async (system: string) => system.includes('# Slide Content Generator')
      ? JSON.stringify(authoredContent) : JSON.stringify(narration));
    mocks.compiledContinuation.mockImplementation((generated: GeneratedSlideContent, current: SceneOutline) =>
      current.id === page.id ? { ...generated, paginationVersion: 'balanced-v1', teachingText: ['首遍证据'], continuationPages: [{
        ...generated, paginationVersion: 'balanced-v1', teachingText: [marker], elements: [{
          id: 'continuation-evidence', type: 'text', left: 60, top: 140, width: 880, height: 100,
          content: `<p style="font-size:24px">${marker}</p>`, rotate: 0,
        }], contentBindings: [{ sourceContentId: 'continuation-source', elementId: 'continuation-evidence' }],
      }] } : generated);
    const onOutlinesPrepared = vi.fn();
    const result = await generateClassroom(input, { preparedOutlines: [page], onOutlinesPrepared, ...store.callbacks, ...complete.callbacks });
    expect(result.scenes).toHaveLength(2);
    expect(JSON.stringify(result.scenes[1].content)).toContain(marker);
    expect(result.assetContext.outlines.reduce((sum, current) => sum + current.targetDurationSec!, 0)).toBe(page.targetDurationSec);
    expect(onOutlinesPrepared).toHaveBeenCalledTimes(2);
    expect(mocks.narrationInput).toHaveBeenCalledOnce();
    expect(mocks.narrationInput.mock.calls[0][0].pages.map((part: { outline: SceneOutline }) => part.outline.id))
      .toEqual([page.id, `${page.id}--continuation-2`]);
    expect(store.stages.has(`${page.id}--continuation-2:content`)).toBe(true);
    expect(mocks.ai).toHaveBeenCalledTimes(2);
    const adoptedOutlines = structuredClone(result.assetContext.outlines);
    mocks.ai.mockClear();
    const resumed = await generateClassroom(input, { preparedOutlines: result.assetContext.outlines, ...store.callbacks, ...complete.callbacks });
    expect(resumed.assetContext.outlines).toEqual(adoptedOutlines);
    expect(resumed.scenes.map((scene) => scene.content)).toEqual(result.scenes.map((scene) => scene.content));
    expect(mocks.ai).not.toHaveBeenCalled();
    expect(mocks.replan).not.toHaveBeenCalled();
  });

  it('keeps an off-canvas native draft with diagnostics and completes without reauthoring', async () => {
    mocks.layout.mockResolvedValueOnce({ status: 'checked', issues: ['画布溢出'],
      findings: [{ id: `${outline.id}:overflow:bottom-text`, title: '文字超出画布',
        evidence: '文本框排到了页外', elementId: 'bottom-text' }] });
    mocks.layout.mockResolvedValueOnce({ status: 'checked', issues: ['画布溢出'],
      findings: [{ id: `${outline.id}:overflow:bottom-text`, title: '文字超出画布',
        evidence: '重排后坐标仍在页外', elementId: 'bottom-text' }] });
    mocks.ai.mockImplementation(async (system: string) => system.includes('# Slide Content Generator')
      ? JSON.stringify(authoredContent) : JSON.stringify(narration));
    const result = await generateClassroom(input, { preparedOutlines: [outline] });
    expect(result.scenes).toHaveLength(1);
    expect(result.qualityReport.warnings).toEqual([expect.stringContaining('文字超出画布')]);
    const calls = mocks.ai.mock.calls.filter(([system]) => system.includes('# Slide Content Generator'));
    expect(calls).toHaveLength(1);
    expect(calls.every(([system]) => !system.includes('The compiler chooses balanced page breaks'))).toBe(true);
  });

  it('round-trips real outline fingerprints through persistence and resumes without reauthoring', async () => {
    mocks.ai.mockResolvedValueOnce(JSON.stringify(authoredContent)).mockResolvedValueOnce(JSON.stringify(narration));
    let prepared: SceneOutline[] = [];
    let checkpoint: PageCheckpointSnapshot | undefined;
    const first = await generateClassroom(input, { preparedOutlines: [outline],
      onOutlinesPrepared: (outlines) => { prepared = JSON.parse(JSON.stringify(outlines)); },
      onSceneCompleted: (outline, scene) => { checkpoint = JSON.parse(JSON.stringify({ pageKey: outline.id, outlineFingerprint: fingerprintSceneOutline(outline), scene })); },
    });
    expect(checkpoint).toBeDefined();
    expect(mocks.ai).toHaveBeenCalledTimes(2);
    mocks.ai.mockClear();
    mocks.sketch.mockClear();
    const restored = await generateClassroom(input, { preparedOutlines: prepared,
      loadSceneCheckpoint: (outline, _index, stageId) => restoreSceneCheckpoint(outline, checkpoint, stageId),
    });
    expect(mocks.ai).not.toHaveBeenCalled();
    expect(mocks.sketch).not.toHaveBeenCalled();
    expect(mocks.prepare).not.toHaveBeenCalled();
    expect(restored.scenes[0].id).toBe(first.scenes[0].id);
    expect(restored.scenes[0].stageId).toBe(restored.stage.id);
    expect(restored.scenes[0].stageId).not.toBe(first.stage.id);
    expect(restored.scenes[0].content).toEqual(first.scenes[0].content);
    expect(restored.scenes[0].actions).toEqual(first.scenes[0].actions);
    expect(restored.assetContext.outlines[0].spatialBudget).toEqual(spatialBudget);
  });

  it('replays saved raw content through the same validators without calling the provider', async () => {
    mocks.ai.mockResolvedValue(JSON.stringify(narration));
    const onStageAuthoringResponse = vi.fn();
    await generateClassroom(input, { preparedOutlines: [outline], onStageAuthoringResponse,
      loadStageAuthoringResponse: (_page, stage) => stage === 'content' ? JSON.stringify(authoredContent) : null,
    });
    expect(mocks.ai).toHaveBeenCalledOnce();
    expect(mocks.ai.mock.calls[0][0]).not.toContain('# Slide Content Generator');
    expect(onStageAuthoringResponse).toHaveBeenCalledOnce();
    expect(onStageAuthoringResponse.mock.calls[0][0].stage).toBe('actions');
  });

  it('executes a compiled current blueprint without a second section teaching-design request', async () => {
    const blueprint: TeachingBlueprint = {
      schemaVersion: 3, inputFingerprint: 'compiled-design', assessmentMode: 'adaptive', createdAt: '2026-09-23T00:00:00Z',
      budget: { totalDurationSec: 70, teachingDurationSec: 60, learnerActivityDurationSec: 0, assessmentDurationSec: 10,
        teachingRatio: 60 / 70, assessmentRatio: 10 / 70 },
      sections: [{ id: 'compiled-section', title: '证据支持结论', order: 0, learningObjective: '依据独立证据作出判断',
        sharedContext, knowledgePointIds: ['evidence'],
        units: [{ id: 'evidence-unit', title: '独立证据', knowledgePointIds: ['evidence'], learningOutcome: '说明证据如何支持判断',
          explanation: '独立证据为事实判断提供依据。', mechanism: '先核对来源，再判断结论。', workedExample: '',
          conditions: [], misconceptions: [], sourceKind: 'course-source', evidenceQuotes: [],
          explanationNodes: [{ id: 'evidence-concept', kind: 'concept', content: '独立证据为事实判断提供依据。',
            knowledgePointIds: ['evidence'], prerequisiteNodeIds: [], provenance: 'course-source' }],
        }],
        pages: [{ id: 'compiled-page', type: 'slide', title: '独立证据的作用', unitIds: ['evidence-unit'], knowledgePointIds: ['evidence'],
          description: '说明独立证据支持结论的关系。', keyPoints: ['独立证据为事实判断提供依据。'], teachingObjective: '解释证据与结论的关系',
          introducesNodeIds: ['evidence-concept'], taskConnection: { mode: 'none', rationale: '直接理解证据概念。' },
        }],
        assessmentFocus: ['说明证据与结论的关系'], understandingCriteria: { goals: ['解释独立证据'], answerEssentials: ['追溯原始来源'], misconceptions: ['转载数量等于证据数量'], supportingUnitIds: ['evidence-unit'] },
        teachingDurationSec: 60, learnerActivityDurationSec: 0, assessmentDurationSec: 10,
      }],
    };
    const compiled = teachingBlueprintToOutlines(blueprint, '使用简体中文').filter((page) => page.type === 'slide');
    expect(compiled[0].teachingBrief?.designVersion).toBe(TEACHING_BLUEPRINT_COMPILED_BRIEF_VERSION);
    mocks.ai.mockImplementation(async (system: string) => {
      if (system.includes('# Slide Content Generator')) return JSON.stringify({ ...authoredContent,
        elements: authoredContent.elements.map((element) => element.id === 'native-evidence'
          ? { ...element, contentRef: 'adopted-content-1' } : element) });
      if (system === 'Section teaching narration') return JSON.stringify(narration);
      throw new Error(`Unexpected additional teaching-design request: ${system.slice(0, 80)}`);
    });
    const result = await generateClassroom({ ...input, sceneOutlines: compiled }, {});
    expect(result.scenes).toHaveLength(1);
    expect(mocks.ai).toHaveBeenCalledTimes(2);
    expect(mocks.ai.mock.calls.some(([system]) => system.includes('课程小节的教学设计师'))).toBe(false);
    expect(result.assetContext.outlines[0].teachingBrief?.designVersion).toBe(TEACHING_BLUEPRINT_COMPILED_BRIEF_VERSION);
    expect(result.scenes[0].actions?.some((action) => action.type === 'speech')).toBe(true);
  });

});
