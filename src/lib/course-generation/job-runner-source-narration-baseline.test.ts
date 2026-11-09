import { describe, expect, it, vi } from 'vitest';
import type { GeneratedSlideContent, SceneOutline } from '@/lib/openmaic/types/generation';
import type { Scene } from '@/lib/openmaic/types/stage';
import type { FigureSequenceContract } from '@/lib/textbook/course-visual-binding';
import type { KnowledgePoint } from '@/lib/session/types';
import type { KnowledgeAuthoring } from '@/lib/course-design/knowledge-authoring';
import { formatCourseEvidenceContext, type CourseEvidenceSnapshot } from '@/lib/textbook/course-evidence-types';
import { buildFirstPassTeachingInput } from '@/lib/openmaic/generation/first-pass-authoring';
import { fingerprintGenerationValue, fingerprintSceneOutline, type SceneStageCheckpointSnapshot } from './page-checkpoints';
import {
  buildCourseGenerationKnowledgeContext, createSourceNarrationBaselineCheckpoint, fingerprintCourseFinalizationRequest,
  restoreCompletedTestLessonContext,
  restoreOrGenerateFinalizedClassroom, restoreSourceNarrationBaselineCheckpoint, restoreSourceNarrationBaselineStage,
  sourceNarrationBaselineInputFingerprints,
  type PersistedCourseGenerationRequest,
} from './job-runner';
import { SOURCE_CONTENT_RECOVERY_POLICY, type SourceContentRecoveryCheckpoint } from './source-content-acceptance';
import { fingerprintTestLessonSources } from '@/lib/openmaic/server/classroom-generation';

const modelFingerprint = 'original-resolved-model-and-budget';
const sourceContextFingerprint = 'actual-adopted-passages-quotes-knowledge-and-lists';
const clause = '在协作学习中注意小组分工的合理安排';
const otherClause = '注意对学生自主完成项目的过程进行监督和调整';
const completeClauses = `${clause}。${otherClause}。`;
const explanation = '如果任务分配不均，有的学生可能觉得自己被忽视，学习动力和信心都会受影响。';
const outline: SceneOutline = { id: 'reflection', type: 'slide', order: 0, title: '项目反思',
  description: '解释合理分工的原因', keyPoints: [clause, otherClause], targetDurationSec: 120,
  lectureSectionId: 'reflection-section', generationPurpose: 'knowledge-teaching', knowledgePointIds: ['project-kp'] };
const other: SceneOutline = { ...outline, id: 'other', order: 1, lectureSectionId: 'other-section',
  knowledgePointIds: ['other-kp'], keyPoints: ['已经正确的案例'], targetDurationSec: 80 };
const outlines = [outline, other];
const request: PersistedCourseGenerationRequest = { courseId: 'isolated', courseTitle: '项目教学',
  requirement: '保留已确认的教学案例和原文条件', generationModelString: 'original-teacher-model', sceneOutlines: outlines };
const contract: FigureSequenceContract = { resourceId: 'book-project-list', required: true,
  scope: 'knowledge-point', knowledgePointIds: ['project-kp'], sequenceSemantics: 'enumerated-items',
  orderedSteps: [{ label: clause }, { label: otherClause }] };
const sourceIdentity = { sectionId: outline.lectureSectionId!, sourceFingerprint: 'adopted-book-and-request',
  inputFingerprint: 'current-input', modelFingerprint };
const sourceCheckpoint: SourceContentRecoveryCheckpoint = { schemaVersion: 1, planningPolicy: SOURCE_CONTENT_RECOVERY_POLICY,
  ...sourceIdentity, status: 'pending', attemptsStarted: 2, issues: [], failedNarrationFingerprints: {} };

function fixture(options: { sameSection?: boolean; sameNarrationFingerprint?: boolean; completeSource?: boolean } = {}) {
  const actualOutlines = options.sameSection ? [outline, { ...other, lectureSectionId: outline.lectureSectionId }] : outlines;
  const actualRequest = { ...request, sceneOutlines: actualOutlines };
  const stages: SceneStageCheckpointSnapshot[] = [];
  const scenes = actualOutlines.map((page) => {
    const text = page.id === outline.id ? explanation + (options.completeSource ? completeClauses : '') : '这个案例的操作、观察和推理已验收。';
    const content = { elements: [{ id: `body-${page.id}`, type: 'text', content: page.title,
      left: 60, top: 140, width: 900, height: 100 }] } as GeneratedSlideContent;
    const teachingNarration = { pageId: page.id, segments: [{ id: `${page.id}:speech-1`, pageId: page.id,
      text, semanticIds: [`${page.id}:teaching`] }] };
    for (const stage of ['content', 'narration'] as const) stages.push({ schemaVersion: 1,
      pageKey: page.id, stage, outlineFingerprint: fingerprintSceneOutline(page), modelFingerprint,
      inputFingerprint: stage === 'narration' && options.sameNarrationFingerprint
        ? `${page.lectureSectionId}:original-narration-context` : `${page.id}:original-${stage}-context`,
      payload: stage === 'content' ? { content } : { teachingNarration } });
    return { id: page.id, outlineId: page.id, stageId: 'classroom', title: page.title, order: page.order,
      type: 'slide', content: { type: 'slide', canvas: { id: `canvas-${page.id}`, elements: content.elements } },
      actions: [{ id: `${page.id}:speech-1`, type: 'speech', text, audioUrl: `/original-${page.id}.wav` }] } as Scene;
  });
  const finalization = { schemaVersion: 1, inputFingerprint: fingerprintCourseFinalizationRequest(actualRequest),
    generated: { stage: { id: 'classroom' }, scenes, assetContext: { outlines: actualOutlines } } };
  const baseline = createSourceNarrationBaselineCheckpoint({ finalization, request: actualRequest, preparedOutlines: actualOutlines,
    stageCheckpoints: stages, sourceContextFingerprint });
  if (!baseline) throw new Error('Fixture must be a complete identity-checked baseline');
  return { finalization, baseline, stages, actualRequest };
}

function authoringFixture(): KnowledgeAuthoring {
  return {
    claims: [{ id: 'source', kind: 'textbook', text: '处理对象决定所需的表示形式。', sources: [] },
      { id: 'application', kind: 'derived', text: '当前程序的具名字段接口要求记录按相应字段提供。',
        logicalConditions: ['当前程序只接收具名字段'], basisClaimIds: ['source'], sources: [] },
      { id: 'unused', kind: 'derived', text: '未采用概括不能增加当前页的讲授职责。', sources: [] }],
    examples: [{ id: 'record', kind: 'constructed', title: '输入一条记录', purpose: '说明具体接口要求',
      facts: [], explanation: '旧案例解释副本', objectAndTask: '把一条记录交给当前程序处理',
      assumptions: ['当前程序只接收具名字段'], actions: ['按接口字段提供同一条完整记录'], outcome: '程序收到所需输入',
      correspondences: [{ claimId: 'application', claimPhrase: '具名字段接口',
        caseElement: { field: 'actions', index: 0 } }], sources: [] }],
    exampleCoverage: [],
  };
}

it('passes selections to current generation without changing historical source identities', () => {
  const selection = { schemaVersion: 1 as const, purpose: '选择必要材料', excerptRefs: [], status: 'not-applicable' as const };
  const points = [{ id: 'point', evidenceItemIds: [], teachingSelection: selection }];
  expect(buildCourseGenerationKnowledgeContext(points).sourceKnowledgePoints).toEqual([{ id: 'point', evidenceItemIds: [] }]);
  const current = buildCourseGenerationKnowledgeContext(points, 'selected-materials-v1');
  expect(current.sourceKnowledgePoints?.[0]?.teachingSelection).toEqual(selection);
  expect(current.sourceKnowledgePoints?.[0]?.teachingSelection).not.toBe(selection);
});

describe('separate production teaching knowledge and immutable source adoption', () => {
  it('preserves empty and absent adoption fields without adding authoring to their identity', () => {
    const points = [{ id: 'empty', evidenceItemIds: [], authoring: authoringFixture() },
      { id: 'legacy', authoring: authoringFixture() }, { id: 'adopted', evidenceItemIds: ['original'] }];
    const before = JSON.stringify(points);
    const context = buildCourseGenerationKnowledgeContext(points);
    expect(context.sourceKnowledgePoints).toEqual([{ id: 'empty', evidenceItemIds: [] },
      { id: 'legacy' }, { id: 'adopted', evidenceItemIds: ['original'] }]);
    expect(context.sourceKnowledgePoints![0]!.evidenceItemIds).not.toBe(points[0]!.evidenceItemIds);
    expect(context.teachingAuthoringKnowledge!.map((point) => point.id)).toEqual(['empty', 'legacy']);
    expect(context.teachingAuthoringKnowledge![0]).not.toHaveProperty('evidenceItemIds');
    expect(JSON.stringify(points)).toBe(before);
    expect(buildCourseGenerationKnowledgeContext(undefined)).toEqual({ sourceKnowledgePoints: undefined,
      teachingAuthoringKnowledge: undefined });
  });

  it('resolves actual prior claim and case dependencies without expanding current page duties', () => {
    const prior = authoringFixture();
    const empty: KnowledgeAuthoring = { claims: [], examples: [], exampleCoverage: [] };
    const points: Array<Pick<KnowledgePoint, 'id' | 'evidenceItemIds' | 'authoring'>> = [
      { id: 'prior', evidenceItemIds: ['original'], authoring: prior },
      { id: 'current', evidenceItemIds: [], authoring: empty },
      { id: 'unrelated', authoring: authoringFixture() },
    ];
    const current: SceneOutline = { ...outline, knowledgePointIds: ['current'], teachingBrief: {
      schemaVersion: 1, explanation: '兼容副本', examples: [], conditions: [], evidence: [], assessmentFocus: '判断输入条件',
      teachingPlan: { purpose: '使用已建立的接口条件作判断', priorKnowledge: '已理解当前程序的接口',
        newContent: '兼容副本', learnerQuestion: '怎样判断这次输入', reasoningSteps: [], takeaway: '兼容概括',
        visibleContent: [], narrationFocus: [], introduces: ['current-analysis'] },
      understandingCriteria: { goals: ['根据给定接口判断输入'], answerEssentials: [], misconceptions: [], supportingUnitIds: [],
        basis: [{ id: 'application-goal', goal: '根据给定接口判断输入', nodeIds: ['prior-analysis'],
          claimRefs: [{ knowledgePointId: 'prior', claimId: 'application' }],
          exampleRefs: [{ knowledgePointId: 'prior', exampleId: 'record' }] }] },
      authoring: { knowledge: [{ knowledgePointId: 'current', authoring: empty }], examplePlans: [],
        nodes: [{ id: 'current-analysis', kind: 'mechanism', content: '本页只说明新增判断。',
          knowledgePointIds: ['current'], prerequisiteNodeIds: ['prior-analysis'], provenance: 'derived', claimRefs: [], quoteDuties: [] }],
        basisNodes: [{ id: 'prior-analysis', kind: 'relation', content: '此前依据具体接口解释过输入条件。',
          knowledgePointIds: ['prior'], prerequisiteNodeIds: [], provenance: 'derived',
          claimRefs: [{ knowledgePointId: 'prior', claimId: 'application' }], quoteDuties: [] }],
      },
    } };
    const context = buildCourseGenerationKnowledgeContext(points);
    const requestBody = buildFirstPassTeachingInput([current], context.teachingAuthoringKnowledge);
    expect(requestBody.catalog.statements.map((claim) => [claim.knowledgePointId, claim.claimId]))
      .toEqual([['prior', 'application'], ['prior', 'source']]);
    expect(requestBody.catalog.cases[0]).toMatchObject({ knowledgePointId: 'prior', exampleId: 'record',
      claimRefs: [{ knowledgePointId: 'prior', claimId: 'application' }] });
    expect(requestBody.catalog.texts[requestBody.catalog.cases[0]!.assumptionsRefs![0]!]).toBe(prior.examples[0]!.assumptions![0]);
    expect(requestBody.catalog.basisNodes![0]).toMatchObject({ id: 'prior-analysis', quoteDuties: [] });
    expect(requestBody.catalog.explanationNodes.map((node) => node.id)).toEqual(['current-analysis']);
    expect(requestBody.pages.get(current.id)).toMatchObject({ nodeDuties: [{ nodeId: 'current-analysis', role: 'introduce' }],
      examplePlans: [], caseRefs: [] });
    expect(current.knowledgePointIds).toEqual(['current']);
    expect(context.sourceKnowledgePoints![1]).toEqual({ id: 'current', evidenceItemIds: [] });
    expect(JSON.stringify(requestBody.catalog)).not.toContain('未采用概括');
    expect(JSON.stringify(requestBody.catalog)).not.toContain('旧案例解释副本');
  });

  it.each(['source-fingerprint', 'legacy-source-witness'] as const)(
    'keeps completed trial speech and audio promotion through %s after authoring is supplied separately', (sourceProof) => {
      const { finalization, stages, actualRequest } = fixture({ sameSection: true });
      const trialOutlines = finalization.generated.assetContext.outlines;
      const points = trialOutlines.map((page) => ({ id: page.knowledgePointIds![0]!,
        evidenceItemIds: ['original'], authoring: authoringFixture() }));
      const context = buildCourseGenerationKnowledgeContext(points);
      const sourceEvidence: CourseEvidenceSnapshot = { schemaVersion: 2, version: 1, fingerprint: 'immutable-book',
        createdAt: '2026-10-02T00:00:00Z', retrievalMode: 'hybrid', warnings: [],
        selections: [{ revisionId: 'rev', primary: true, sectionIds: [] }],
        items: [{ id: 'original', kind: 'source-block', title: '原文', content: completeClauses,
          source: { textbookId: 'book', textbookTitle: '教材', revisionId: 'rev', revisionVersion: 1,
            sectionPath: ['项目学习'], sourceBlockId: 'block', quote: completeClauses } }],
        mappings: points.map((point) => ({ sourceKnowledgePointId: point.id, sourceKnowledgePointName: point.id,
          status: 'direct', evidenceItemIds: ['original'], rationale: '原已采用段落' })),
      };
      const sources = { sourceEvidence, sourceKnowledgePoints: context.sourceKnowledgePoints, sourceSequenceContracts: [contract] };
      const oldShape = { ...sources, sourceKnowledgePoints: points.map((point) => ({ id: point.id,
        evidenceItemIds: [...point.evidenceItemIds] })) };
      expect(fingerprintGenerationValue(sources)).toBe(fingerprintGenerationValue(oldShape));
      const target = { sectionId: trialOutlines[0]!.lectureSectionId!, sectionTitle: '已完成试课',
        sceneOutlineIds: trialOutlines.map((page) => page.id), durationSeconds: 200 };
      const promotedRequest: PersistedCourseGenerationRequest = { ...actualRequest,
        generationScope: 'full-course', knowledgePoints: sources.sourceKnowledgePoints,
        teachingSourceContext: formatCourseEvidenceContext(sourceEvidence) };
      const oldNarrationFingerprint = fingerprintGenerationValue('old-completed-trial-section');
      const priorStages = stages.map((stage) => stage.stage === 'narration'
        ? { ...stage, inputFingerprint: oldNarrationFingerprint } : stage);
      const result = restoreCompletedTestLessonContext({ request: promotedRequest, classroomId: 'classroom',
        run: { scope: 'test-lesson', status: 'completed', testLesson: target, fullOutlineCount: 4,
          generatedOutlineIds: trialOutlines.map((page) => page.id) }, sources,
        authoringHistory: [{ request: { ...promotedRequest, generationScope: 'test-lesson', testLesson: target },
          stages: priorStages }],
        finalization: { ...finalization, generated: { ...finalization.generated, id: 'classroom',
          assetContext: { outlines: trialOutlines, ...(sourceProof === 'source-fingerprint'
            ? { narrationSourceFingerprint: fingerprintGenerationValue(oldShape) } : {}) } } },
      });
      expect(result?.narrationStages).toEqual(priorStages.filter((stage) => stage.stage === 'narration'));
      expect(result?.narrationBaseline?.scenes).toEqual(finalization.generated.scenes);
      expect(result?.narrationBaseline?.scenes[0]!.actions![0]).toMatchObject({ text: explanation, audioUrl: '/original-reflection.wav' });
      expect(result?.narrationBaseline?.narrationInputFingerprints).toEqual({
        'reflection-section': [oldNarrationFingerprint],
      });
    });
});

describe('first-section trial continuation identity', () => {
  function promotion(options: { allNonSlide?: boolean } = {}) {
    const { finalization, stages, actualRequest } = fixture({ sameSection: true });
    const trialOutlines = structuredClone(finalization.generated.assetContext.outlines);
    finalization.generated.assetContext.outlines = trialOutlines;
    actualRequest.sceneOutlines = trialOutlines;
    if (options.allNonSlide) {
      trialOutlines[0]!.type = 'interactive';
      trialOutlines[1]!.type = 'quiz';
      finalization.generated.scenes[0]!.type = 'interactive';
      finalization.generated.scenes[0]!.content = { type: 'interactive', html: '<main>完整互动页面</main>' } as Scene['content'];
      finalization.generated.scenes[1]!.type = 'quiz';
      finalization.generated.scenes[1]!.content = { type: 'quiz', questions: [{ id: 'question', type: 'single', question: '检查互动中的判断依据' }] } as Scene['content'];
    }
    trialOutlines[0]!.suggestedImageIds = ['accepted-figure'];
    const points = trialOutlines.map((page) => ({ id: page.knowledgePointIds![0]!, evidenceItemIds: ['original'] }));
    const laterContract = { ...contract, resourceId: 'later-list', knowledgePointIds: ['later'],
      required: false, coveragePolicy: 'authored-scope' as const };
    const originalSources = { sourceKnowledgePoints: points, sourceSequenceContracts: [contract, laterContract] };
    const sources = { ...originalSources, sourceSequenceContracts: [contract, { ...laterContract, required: true }] };
    const image = { id: 'accepted-figure', src: '/original-figure.png', pageNumber: 1, figureId: 'figure',
      assetId: 'original-asset', textbookRelation: 'direct' as const, evidenceItemIds: ['original'],
      knowledgePointIds: [points[0]!.id], sourceTitle: '原教材', required: true };
    const testLesson = { sectionId: trialOutlines[0]!.lectureSectionId!, sectionTitle: '已验收首节',
      sceneOutlineIds: trialOutlines.map((page) => page.id), durationSeconds: 200 };
    const original: PersistedCourseGenerationRequest = { ...actualRequest, testLessonPlanning: 'first-section-v1',
      generationScope: 'test-lesson', fullSceneCount: 2, testLesson, knowledgePoints: points,
      designHandoffId: 'trial-handoff', textbookImages: [image] };
    const current: PersistedCourseGenerationRequest = { ...structuredClone(original), generationScope: 'full-course',
      fullSceneCount: 3, testLesson: undefined, designHandoffId: 'expanded-handoff',
      sceneOutlines: [...structuredClone(trialOutlines), { ...other, id: 'later-page', lectureSectionId: 'later-section' }],
      textbookImages: [structuredClone(image), { ...image, id: 'later-figure', assetId: 'later-asset',
        knowledgePointIds: ['later'], src: '/later-figure.png' }] };
    const fingerprint = fingerprintGenerationValue('accepted-first-section-narration');
    const acceptedStages = stages.map((stage) => ({ ...stage,
      outlineFingerprint: fingerprintSceneOutline(trialOutlines.find((page) => page.id === stage.pageKey)!),
      ...(stage.stage === 'narration' ? { inputFingerprint: fingerprint } : {}) }));
    const input: Parameters<typeof restoreCompletedTestLessonContext>[0] = { request: current, classroomId: 'classroom', sources,
      previousScenes: new Map(finalization.generated.scenes.map((scene) => [scene.id, structuredClone(scene)])),
      run: { scope: 'test-lesson', status: 'completed', testLesson, fullOutlineCount: 2,
        generatedOutlineIds: trialOutlines.map((page) => page.id) },
      authoringHistory: [{ request: original, stages: acceptedStages }],
      finalization: { ...finalization, assetsCompletedAt: '2026-11-08T00:00:00Z', generated: { ...finalization.generated, id: 'classroom',
        assetContext: { outlines: trialOutlines, narrationProgression: trialOutlines,
          narrationSourceFingerprint: fingerprintTestLessonSources(originalSources, trialOutlines) } } },
    };
    return { input, original, current, trialOutlines, sources, finalization };
  }

  it('retains the exact accepted speech and audio while only the plan envelope and unrelated assets grow', () => {
    const { input, finalization } = promotion();
    const result = restoreCompletedTestLessonContext(input);
    expect(result?.narrationBaseline?.scenes).toEqual(finalization.generated.scenes);
    expect(result?.narrationBaseline?.scenes[0]!.actions![0]).toMatchObject({ text: explanation, audioUrl: '/original-reflection.wav' });
    expect(result?.narrationStages).toHaveLength(2);
    expect(result?.scenes).toEqual(finalization.generated.scenes);
  });

  it('uses authenticated persisted final pages when narration checkpoints are incomplete', () => {
    const { input, finalization } = promotion();
    input.authoringHistory = input.authoringHistory!.map((history) => ({ ...history, stages: [] }));
    const result = restoreCompletedTestLessonContext(input);
    expect(result?.narrationBaseline).toBeUndefined();
    expect(result?.scenes).toEqual(finalization.generated.scenes);
  });

  it('promotes a fully authenticated interactive and quiz prefix without slide narration stages', () => {
    const { input, finalization } = promotion({ allNonSlide: true });
    input.authoringHistory = input.authoringHistory!.map((history) => ({ ...history, stages: [] }));
    const result = restoreCompletedTestLessonContext(input);
    expect(result?.scenes).toEqual(finalization.generated.scenes);
    expect(result?.narrationBaseline).toBeUndefined();
    expect(result?.outlines.map((page) => page.type)).toEqual(['interactive', 'quiz']);
    input.request.generationModelString = 'different-model';
    expect(restoreCompletedTestLessonContext(input)).toBeUndefined();
  });

  it.each(['source', 'history'] as const)('still authenticates a non-slide trial against its %s', (change) => {
    const { input, sources } = promotion({ allNonSlide: true });
    if (change === 'source') sources.sourceKnowledgePoints[0]!.evidenceItemIds = ['changed-source'];
    else input.authoringHistory = [];
    expect(restoreCompletedTestLessonContext(input)).toBeUndefined();
  });

  it.each(['missing-scene', 'changed-speech', 'changed-body', 'incomplete-assets'] as const)(
    'rejects an unverified persisted trial even when its request still matches (%s)', (change) => {
      const { input } = promotion();
      const scenes = new Map(input.previousScenes);
      if (change === 'missing-scene') scenes.delete('reflection');
      if (change === 'changed-speech') (scenes.get('reflection')!.actions![0] as { text: string }).text = '后来修改的讲稿';
      if (change === 'changed-body') scenes.get('reflection')!.content = { type: 'slide', canvas: { id: 'changed', elements: [] } } as unknown as Scene['content'];
      if (change === 'incomplete-assets') delete (input.finalization as { assetsCompletedAt?: string }).assetsCompletedAt;
      input.previousScenes = scenes;
      expect(restoreCompletedTestLessonContext(input)).toBeUndefined();
    });

  it.each(['model', 'media-option', 'source', 'source-duty', 'adopted-image', 'missing-image', 'duplicate-image',
    'prefix-content', 'prefix-order', 'prefix-source', 'prefix-budget', 'later-prefix-page', 'full-count', 'old-contract'] as const)(
    'does not authorize a changed accepted first section or input (%s)', (change) => {
      const { input, current, sources } = promotion();
      if (change === 'model') current.generationModelString = 'different-model';
      if (change === 'media-option') current.enableTTS = true;
      if (change === 'source') sources.sourceKnowledgePoints[0]!.evidenceItemIds = ['changed'];
      if (change === 'source-duty') sources.sourceSequenceContracts[0] = { ...contract, orderedSteps: [{ label: '改变原文列表' }] };
      if (change === 'adopted-image') current.textbookImages![0]!.assetId = 'changed-asset';
      if (change === 'missing-image') current.textbookImages!.shift();
      if (change === 'duplicate-image') current.textbookImages!.push({ ...current.textbookImages![0]! });
      if (change === 'prefix-content') current.sceneOutlines![0]!.description = '改变已验收解释';
      if (change === 'prefix-order') current.sceneOutlines = [current.sceneOutlines![1]!, current.sceneOutlines![0]!, current.sceneOutlines![2]!];
      if (change === 'prefix-source') current.sceneOutlines![0]!.sourcePageIds = ['foreign-source'];
      if (change === 'prefix-budget') current.sceneOutlines![0]!.targetDurationSec = 100;
      if (change === 'later-prefix-page') current.sceneOutlines![2]!.lectureSectionId = current.sceneOutlines![0]!.lectureSectionId;
      if (change === 'full-count') current.fullSceneCount = 4;
      if (change === 'old-contract') delete current.testLessonPlanning;
      expect(restoreCompletedTestLessonContext(input)?.narrationBaseline).toBeUndefined();
      if (change !== 'old-contract') expect(restoreCompletedTestLessonContext(input)).toBeUndefined();
    });
});

describe('immutable source narration baseline recovery', () => {
  it('restores original narration and media despite source-content differences without an intermediate baseline capture', async () => {
    const { finalization, stages, baseline } = fixture();
    const persist = vi.fn(async () => baseline);
    const generate = vi.fn();
    const before = JSON.stringify({ finalization, stages });
    const result = await restoreOrGenerateFinalizedClassroom({ checkpoint: finalization, request, preparedOutlines: outlines,
      stageCheckpoints: stages, sourceContextFingerprint, sourceSequenceContracts: [contract], onSourceNarrationBaseline: persist, generate });
    expect(result.restoredFinalization).toBe(finalization);
    expect(result.generated).toBe(finalization.generated);
    expect(result.generated.scenes[0]!.actions![0]).toMatchObject({ text: explanation, audioUrl: '/original-reflection.wav' });
    expect(result.generated.scenes[1]!.actions![0]).toMatchObject({ text: '这个案例的操作、观察和推理已验收。', audioUrl: '/original-other.wav' });
    expect(persist).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
    expect(JSON.stringify({ finalization, stages })).toBe(before);
  });

  it('does not invoke removed content-baseline callbacks, even if they would fail or return a mismatched draft', async () => {
    const { finalization, stages, baseline } = fixture();
    const generate = vi.fn();
    const failedCapture = vi.fn(async () => { throw new Error('checkpoint write failed'); });
    const mismatchedCapture = vi.fn(() => ({ ...baseline, requestFingerprint: 'different-request' }));
    const first = await restoreOrGenerateFinalizedClassroom({ checkpoint: finalization, request, preparedOutlines: outlines,
      stageCheckpoints: stages, sourceContextFingerprint, sourceSequenceContracts: [contract], generate,
      onSourceNarrationBaseline: failedCapture });
    const second = await restoreOrGenerateFinalizedClassroom({ checkpoint: finalization, request, preparedOutlines: outlines,
      stageCheckpoints: stages, sourceContextFingerprint, sourceSequenceContracts: [contract], generate,
      onSourceNarrationBaseline: mismatchedCapture });
    expect(first.generated).toBe(finalization.generated);
    expect(second.generated).toBe(finalization.generated);
    expect(failedCapture).not.toHaveBeenCalled();
    expect(mismatchedCapture).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
  });

  it('keeps the existing finalization without replacing it with later shortened narration', async () => {
    const { finalization, stages, baseline } = fixture();
    const revised = stages.map((stage) => stage.stage === 'narration' ? { ...stage,
      payload: { teachingNarration: { pageId: stage.pageKey, segments: [{ id: `${stage.pageKey}:speech-1`, text: '后来缩写的稿子' }] } } } : stage);
    const generate = vi.fn();
    const persist = vi.fn();
    const original = JSON.stringify(baseline);
    const result = await restoreOrGenerateFinalizedClassroom({ checkpoint: finalization, request, preparedOutlines: outlines,
      sourceNarrationBaseline: baseline, stageCheckpoints: revised, sourceContextFingerprint, sourceSequenceContracts: [contract],
      onSourceNarrationBaseline: persist, generate });
    expect(result.generated).toBe(finalization.generated);
    expect(result.generated.scenes[0]!.actions![0]).toMatchObject({ text: explanation, audioUrl: '/original-reflection.wav' });
    expect(persist).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
    expect(JSON.stringify(baseline)).toBe(original);
  });

  it('resumes the same full original on every attempt without a new model call or content baseline rewrite', async () => {
    const { finalization, stages, baseline } = fixture();
    const generate = vi.fn();
    const persist = vi.fn(async () => baseline);
    const args = { checkpoint: finalization, request, preparedOutlines: outlines,
      stageCheckpoints: stages, sourceContextFingerprint, sourceSequenceContracts: [contract],
      onSourceNarrationBaseline: persist, generate };
    const first = await restoreOrGenerateFinalizedClassroom(args);
    const second = await restoreOrGenerateFinalizedClassroom({ ...args, sourceNarrationBaseline: baseline });
    expect(first.generated).toBe(finalization.generated);
    expect(second.generated).toBe(first.generated);
    expect(second.generated.scenes[0]!.actions![0]).toMatchObject({ text: explanation, audioUrl: '/original-reflection.wav' });
    expect(persist).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
  });

  it('retains the source-valid finalization fast path without recapturing or reassembling an old course', async () => {
    const { finalization, baseline, stages } = fixture();
    const valid = structuredClone(finalization);
    valid.generated.scenes[0]!.actions!.push({ id: 'complete-source', type: 'speech', text: completeClauses });
    const generate = vi.fn();
    const persist = vi.fn();
    const result = await restoreOrGenerateFinalizedClassroom({ checkpoint: valid, request, preparedOutlines: outlines,
      sourceNarrationBaseline: baseline, stageCheckpoints: stages, sourceContextFingerprint, sourceSequenceContracts: [contract],
      onSourceNarrationBaseline: persist, generate });
    expect(result.restoredFinalization).toBe(valid);
    expect(generate).not.toHaveBeenCalled();
    expect(persist).not.toHaveBeenCalled();
  });

  it('copies the original evidence instead of retaining mutable references to the current stages', () => {
    const { baseline, stages } = fixture();
    (stages.find((stage) => stage.stage === 'narration')!.payload as { teachingNarration: { segments: { text: string }[] } })
      .teachingNarration.segments[0]!.text = '后来替换的讲稿';
    expect(restoreSourceNarrationBaselineCheckpoint(baseline, request, outlines, sourceContextFingerprint)).toBe(baseline);
    expect(baseline.finalization.generated.scenes[0]!.actions![0]).toMatchObject({ text: explanation });
  });

  it('rejects changed requests, exact outline duties, missing pages, models and altered original speech', () => {
    const { baseline } = fixture();
    expect(restoreSourceNarrationBaselineCheckpoint(baseline, { ...request, requirement: '不同来源要求' }, outlines, sourceContextFingerprint)).toBeNull();
    expect(restoreSourceNarrationBaselineCheckpoint(baseline, { ...request, generationModelString: 'new-model' }, outlines, sourceContextFingerprint)).toBeNull();
    expect(restoreSourceNarrationBaselineCheckpoint(baseline, request, [{ ...outline, keyPoints: ['新归属'] }, other], sourceContextFingerprint)).toBeNull();
    expect(restoreSourceNarrationBaselineCheckpoint(baseline, request, [outline], sourceContextFingerprint)).toBeNull();
    expect(restoreSourceNarrationBaselineCheckpoint(baseline, request,
      [{ ...outline, targetDurationSec: 121 }, other], sourceContextFingerprint)).toBeNull();
    expect(restoreSourceNarrationBaselineCheckpoint({ ...baseline, modelFingerprint: 'new-budget' }, request, outlines, sourceContextFingerprint)).toBeNull();
    expect(restoreSourceNarrationBaselineCheckpoint({ ...baseline, narrationStages: baseline.narrationStages.slice(1) }, request, outlines, sourceContextFingerprint)).toBeNull();
    expect(restoreSourceNarrationBaselineCheckpoint({ ...baseline, bodyStages: baseline.bodyStages.slice(1) }, request, outlines, sourceContextFingerprint)).toBeNull();
    expect(restoreSourceNarrationBaselineCheckpoint(baseline, request, outlines, 'changed-original-source')).toBeNull();
    const changedSpeech = structuredClone(baseline);
    const action = changedSpeech.finalization.generated.scenes[0]!.actions![0]!;
    if (action.type === 'speech') action.text = '只剩合理分工，没有原因';
    expect(restoreSourceNarrationBaselineCheckpoint(changedSpeech, request, outlines, sourceContextFingerprint)).toBeNull();
  });

  it('reuses one complete matching old context per section without excluding source-content differences', () => {
    const { baseline } = fixture();
    expect(sourceNarrationBaselineInputFingerprints(baseline, [contract])).toEqual({
      'reflection-section': ['reflection:original-narration-context'],
      'other-section': ['other:original-narration-context'],
    });
    const shared = fixture({ sameSection: true, sameNarrationFingerprint: true, completeSource: true });
    expect(sourceNarrationBaselineInputFingerprints(shared.baseline, [contract])).toEqual({
      'reflection-section': ['reflection-section:original-narration-context'],
    });
    const inconsistent = fixture({ sameSection: true, completeSource: true });
    expect(sourceNarrationBaselineInputFingerprints(inconsistent.baseline, [contract])).toEqual({});
  });

  it('still excludes incomplete scene or narration context bindings from section fingerprint reuse', () => {
    const { baseline } = fixture({ sameSection: true, sameNarrationFingerprint: true });
    expect(sourceNarrationBaselineInputFingerprints(baseline, [contract])).toEqual({
      'reflection-section': ['reflection-section:original-narration-context'],
    });
    const missingScene = structuredClone(baseline);
    missingScene.finalization.generated.scenes = missingScene.finalization.generated.scenes.slice(1);
    expect(sourceNarrationBaselineInputFingerprints(missingScene, [contract])).toEqual({});
    const missingNarration = { ...baseline, narrationStages: baseline.narrationStages.slice(1) };
    expect(sourceNarrationBaselineInputFingerprints(missingNarration, [contract])).toEqual({});
  });
});

describe('original narration stage priority', () => {
  const restore = (overrides: Partial<Parameters<typeof restoreSourceNarrationBaselineStage>[0]> = {}) => {
    const { baseline, stages } = fixture();
    return restoreSourceNarrationBaselineStage({ baseline, outline, stage: 'narration', modelFingerprint,
      inputFingerprint: 'reflection:original-narration-context', bodyCheckpoint: stages[0],
      sourceIdentity, sourceCheckpoint, ...overrides });
  };

  it('prioritizes the actual original while keeping spent old source attempts intact', () => {
    expect(restore()).toMatchObject({ teachingNarration: { segments: [{ text: explanation }] } });
    expect(sourceCheckpoint.attemptsStarted).toBe(2);
  });

  it('lets identity-matched accepted insertion stages win over the old original', () => {
    expect(restore({ sourceCheckpoint: { ...sourceCheckpoint, status: 'accepted', authoringMode: 'insertion-v1',
      insertionAttemptsStarted: 1 } })).toBeNull();
    expect(restore({ sourceCheckpoint: { ...sourceCheckpoint, status: 'accepted', authoringMode: 'insertion-v1',
      insertionAttemptsStarted: 1, sourceFingerprint: 'other-book' } })).not.toBeNull();
    expect(restore({ sourceCheckpoint: { ...sourceCheckpoint, status: 'accepted' } })).not.toBeNull();
  });

  it('never bypasses the original context hash, model, current body, outline or source identity chain', () => {
    expect(restore({ inputFingerprint: 'new-section-bridge' })).toBeNull();
    expect(restore({ modelFingerprint: 'different-model' })).toBeNull();
    expect(restore({ stage: 'content' })).toBeNull();
    expect(restore({ sourceIdentity: undefined })).toBeNull();
    expect(restore({ bodyCheckpoint: undefined })).toBeNull();
    expect(restore({ outline: { ...outline, description: '改为新的职责' } })).toBeNull();
    const { stages } = fixture();
    const changed = structuredClone(stages[0]!);
    (changed.payload as { content: GeneratedSlideContent }).content.elements[0]!.left += 20;
    expect(restore({ bodyCheckpoint: changed })).toBeNull();
  });
});
