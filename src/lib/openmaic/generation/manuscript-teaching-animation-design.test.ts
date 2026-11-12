import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { runWithGenerationPerformance, type GenerationPerformanceSnapshot } from '../../course-generation/performance';
import type { TeachingAnimationResource } from '../teaching-animation/types';
import type { SceneOutline, GeneratedSlideContent } from '../types/generation';
import type { NarrationModuleOutput } from './action-binding-types';
import { animationManuscriptFingerprint } from '../teaching-animation/resource';
import { teachingAnimationSampleProgresses } from '../teaching-animation/frame';
import { sampleTeachingAnimationNodeStates } from '../teaching-animation/html-scene';
import { compileManuscriptVisualActions, generateManuscriptVisualActions } from './manuscript-visual-actions';
import { preservesTeachingAnimationFacts, restoreTeachingAnimationResources, TEACHING_ANIMATION_AUTHORING_RULES,
  TEACHING_HTML_ANIMATION_AUTHORING_RULES, TEACHING_AUTHORED_ANIMATION_AUTHORING_RULES,
  TEACHING_DESIGNED_ANIMATION_AUTHORING_RULES, TEACHING_SINGLE_PASS_ANIMATION_AUTHORING_RULES,
  buildTeachingAnimationAuthoringCatalog, compactTeachingAnimationAnchors, expandTeachingAnimationStateChanges, expandTeachingAnimationAuthoringOutput,
  structuredFirstPassTeachingAnimationRules, teachingAnimationFirstPassBudgetReference, TEACHING_ANIMATION_PPT_GUIDANCE,
  IMMUTABLE_MANUSCRIPT_VISUAL_CUE_RULES } from './manuscript-teaching-animations';
import { TEACHING_ANIMATION_HOST_PADDING_PX, TEACHING_ANIMATION_REFERENCE_CONTENT_SIZES,
  TEACHING_ANIMATION_REFERENCE_STAGE_SIZES } from '../teaching-animation/capabilities';
import { CURRENT_TEACHING_ANIMATION_POLICY, isTeachingAnimationPolicy, teachingAnimationPolicyForNewRequest, teachingAnimationNarrationGuidance,
  PLANNED_FIRST_PASS_TEACHING_ANIMATION_AUTHORING_VERSION, STRUCTURED_FIRST_PASS_TEACHING_ANIMATION_AUTHORING_VERSION,
  IMMUTABLE_CUE_FIRST_PASS_TEACHING_ANIMATION_AUTHORING_VERSION, PLANNED_PPT_ROUTING_TEACHING_ANIMATION_AUTHORING_VERSION,
  teachingAnimationAuthoringVersionForNewRequest, isTeachingAnimationAuthoringVersion, isStructuredFirstPassTeachingAnimationAuthoringVersion,
  type TeachingAnimationAuthoringVersion } from '../teaching-animation/policy';
import { createCourseOutputBudget } from './course-output-budget';
import { auditTeachingAnimationVisualDesign, auditTeachingAnimationPageCoverage } from '../teaching-animation/visual-design';

const source = '观察实际差异，比较已经展示的依据，再得出对应结论。';
const text = '先看依据。再比较差异。最后返回课件。';
const outline: SceneOutline = { id: 'comparison', type: 'slide', title: '观察与比较', description: source, order: 0, keyPoints: [] };
const narration: NarrationModuleOutput = { pageId: outline.id, segments: [{ id: 'saved', pageId: outline.id, text, semanticIds: [] }] };
const content: GeneratedSlideContent = { elements: [{ id: 'ppt-evidence', type: 'text', content: '已有依据', left: 0, top: 0,
  width: 500, height: 100, rotate: 0, defaultFontName: 'Noto Sans SC', defaultColor: '#000000' }] };
const at = (quote: string) => ({ speechId: 'saved', speechAnchor: { quote, occurrence: 0 } });
function animation(): TeachingAnimationResource {
  return { kind: 'teaching-animation', version: 2, id: 'model-id', actionPolicy: 'authored-v1',
    title: '观察差异', question: '依据如何支持结论？', rationale: '比较当前证据', sourceBasis: [source], visualIdea: '逐项比较依据',
    manuscriptFingerprint: animationManuscriptFingerprint(narration.segments), width: 1280, height: 720, layers: [],
    scene: { html: '<section class="scene"><p data-node="evidence">已经观察到的依据</p><p data-node="result">对应的比较结论</p></section>',
      css: '.scene{display:flex;flex-direction:column;font-size:32px;line-height:1.4;gap:24px}' },
    beats: [{ id: 'observe', goal: '建立比较依据', explanation: source, durationMs: 800, ...at('先看依据'), poses: [], states: [{ nodeId: 'evidence' }] },
      { id: 'compare', goal: '比较并解释结论', explanation: source, durationMs: 800, ...at('再比较差异'), poses: [], states: [{ nodeId: 'evidence' }, { nodeId: 'result' }] }],
    exit: at('最后返回课件'), visualDesign: { version: 'visual-evidence-v1', objective: '看清依据与结论的对应',
      subjects: [{ id: 'given', label: '比较依据', kind: 'text', nodeIds: ['evidence'], sourceQuote: source },
        { id: 'conclusion', label: '比较结论', kind: 'text', nodeIds: ['result'], sourceQuote: source }],
      moments: [{ beatId: 'observe', subjectIds: ['given'], observe: '已给出的依据', infer: '建立比较前提' },
        { beatId: 'compare', subjectIds: ['given', 'conclusion'], observe: '依据和结论的对应', infer: '差异支持结论' }], pptComplements: [] } };
}
const output = (resource: unknown) => ({ pageId: outline.id, cues: [], teachingAnimations: [resource] });
const compile = (resource: unknown, policy: 'teaching-animation-v3' | 'teaching-animation-v4' = 'teaching-animation-v4', speech = narration) =>
  compileManuscriptVisualActions({ outline, content, narration: speech, teachingAnimationPolicy: policy, output: output(resource) });

function beforeSharedProcessGuidance(system: string): string {
  const marker = '\n\nFor an adopted process,';
  const start = system.indexOf(marker);
  expect(start).toBeGreaterThan(0);
  const nextParagraph = system.indexOf('\n\n', start + 2);
  const end = nextParagraph < 0 ? system.length : nextParagraph;
  const guidance = system.slice(start + 2, end);
  expect(guidance).toContain('Preserve branches, loop returns and independent processes; never connect unrelated nodes.');
  expect(guidance).toContain('Every waypoint belongs to its cue speechId.');
  expect(guidance).toContain('Do not infer a process from adjacent content or force a cue for every paragraph.');
  return system.slice(0, start) + system.slice(end);
}

describe('planned first-pass authoring ownership', () => {
  const authoring = PLANNED_FIRST_PASS_TEACHING_ANIMATION_AUTHORING_VERSION;
  const checked = async (resource: TeachingAnimationResource) => ({ resourceId: resource.id, status: 'checked' as const,
    method: 'teaching-animation-player-chromium-v2' as const, framesChecked: 150, issues: [] });
  const groupedAction = { nodeIds: ['evidence', 'result'], effect: 'highlight', reason: '同时核对已有依据与结论的对应', at: 0.2, durationMs: 200 };
  const fullResource = () => {
    const resource = animation();
    resource.visualIdea = resource.visualDesign!.objective;
    resource.beats[1].actions = groupedAction.nodeIds.map(nodeId => ({ nodeId, effect: 'highlight' as const,
      reason: groupedAction.reason, at: groupedAction.at, durationMs: groupedAction.durationMs }));
    return resource;
  };
  const compactResource = (resource = fullResource()) => {
    const catalog = buildTeachingAnimationAuthoringCatalog({ adoptedOriginalSources: source }, narration);
    const sourceId = catalog.sourceCatalog[0].id;
    return { ...resource, visualIdea: undefined, sourceBasis: undefined, sourceBasisRefs: [sourceId],
      beats: resource.beats.map(({ states: _states, ...beat }, index) => ({ ...beat,
        stateChanges: { show: index ? ['result'] : ['evidence'], hide: [] },
        ...(index ? { actions: [groupedAction] } : {}) })),
      visualDesign: { ...resource.visualDesign!, subjects: resource.visualDesign!.subjects.map(({ sourceQuote: _quote, ...subject }) =>
        ({ ...subject, sourceRef: sourceId as string | { sourceId: string; quote: string } })) } };
  };

  it.each(['teaching-animation-v5', 'teaching-animation-v6'] as const)(
    'expands exact evidence, explicit visibility and grouped actions into the same complete %s player resource', async teachingAnimationPolicy => {
      const expected = compileManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy, output: output(fullResource()) });
      const compact = compactResource();
      const before = structuredClone(compact);
      const aiCall = vi.fn().mockResolvedValue(JSON.stringify(output(compact))), repairAiCall = vi.fn();
      const result = await generateManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy,
        teachingAnimationAuthoringVersion: authoring, teachingSourceContext: source, aiCall, repairAiCall, auditAnimation: checked });
      expect(result.teachingAnimations).toEqual(expected.teachingAnimations);
      expect(result.actions).toEqual(expected.actions); expect(result.issues).toEqual([]);
      expect(aiCall).toHaveBeenCalledOnce(); expect(repairAiCall).not.toHaveBeenCalled(); expect(compact).toEqual(before);
      const system = aiCall.mock.calls[0][0];
      expect(system).toContain('PLANNED_FIRST_PASS_ANIMATION_V1:');
      expect(system).toContain('EXPLICIT_ACTION_GROUPS_V1:');
      expect(system).toContain('EITHER complete states OR explicit stateChanges');
      expect(system).not.toContain('SINGLE_PASS_FINAL_OUTPUT:');
      if (teachingAnimationPolicy === 'teaching-animation-v6') {
        expect(system).toContain('There is no automatic model review or model repair');
        expect(result.teachingAnimationGeneration).toMatchObject({ automaticRepair: false });
      } else expect(system).toContain('A single bounded local repair may target a real remaining defect');
      expect(result.teachingAnimationGeneration).toMatchObject({ authoringContractRevision: authoring, repairStatus: 'not-needed' });
    },
  );

  it('does not reinterpret the new compact wire format in an old v5 checkpoint', () => {
    const compact = compactResource(), catalog = buildTeachingAnimationAuthoringCatalog({ adoptedOriginalSources: source }, narration);
    const decoded = expandTeachingAnimationAuthoringOutput(compact, catalog);
    const result = compileManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: 'teaching-animation-v5', output: output(decoded) });
    expect(result.teachingAnimations).toEqual([]); expect(result.issues.length).toBeGreaterThan(0);
  });

  it('indexes a long adopted source without losing bytes, splitting surrogate pairs or asking the author to recopy an excerpt', async () => {
    const prefix = '  必须保留前提与全部步骤。\r\n';
    const longSource = prefix + '甲'.repeat(3999 - prefix.length) + '🙂\r\n'
      + '另一项必要条件。\n'.repeat(650) + '完整结论，保留末尾空格。  ';
    const oldCatalog = buildTeachingAnimationAuthoringCatalog({ adoptedOriginalSources: longSource }, narration);
    expect(oldCatalog.sourceCatalog).toHaveLength(1); expect(oldCatalog.sourceCatalog[0].text).toBe(longSource);
    const catalog = buildTeachingAnimationAuthoringCatalog({ adoptedOriginalSources: longSource, repeated: longSource }, narration,
      { partitionSourcePassages: true });
    const evidence = catalog.sourceEvidence as { adoptedOriginalSources: { sourceIds: string[] }; repeated: { sourceIds: string[] } };
    expect(evidence.adoptedOriginalSources.sourceIds).toEqual(evidence.repeated.sourceIds);
    const texts = new Map(catalog.sourceCatalog.map(({ id, text }) => [id, text]));
    const restored = evidence.adoptedOriginalSources.sourceIds.map(id => texts.get(id)).join('');
    expect(new TextEncoder().encode(restored)).toEqual(new TextEncoder().encode(longSource));
    expect(catalog.sourceCatalog.every(entry => entry.text.length <= 4000 && !/^[\udc00-\udfff]|[\ud800-\udbff]$/.test(entry.text))).toBe(true);
    const aiCall = vi.fn().mockResolvedValue(JSON.stringify({ pageId: outline.id, cues: [], teachingAnimations: [] }));
    await generateManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: 'teaching-animation-v5',
      teachingSourceContext: longSource, aiCall });
    await generateManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: 'teaching-animation-v6',
      teachingAnimationAuthoringVersion: authoring, teachingSourceContext: longSource, aiCall });
    const [system, prompt] = aiCall.mock.calls[1], request = JSON.parse(prompt);
    expect(system).toContain('Use sourceBasisRefs:[catalog ID,...] and each subject.sourceRef:catalog ID');
    expect(system).toContain('Do not write sourceBasis, sourceQuote, quote, or your own excerpt');
    expect(system).toContain('SOURCE_DEPENDENCIES_AND_SPEECH:');
    expect(system).not.toContain('sourceRef:sourceCatalog ID or {sourceId,quote?');
    expect(request.sourceCatalog.every((entry: { text: string }) => entry.text.length <= 4000)).toBe(true);
    const reference = teachingAnimationFirstPassBudgetReference(system, prompt);
    expect(reference.system).toBe(aiCall.mock.calls[0][0]);
    expect(JSON.parse(reference.prompt)).toEqual(JSON.parse(aiCall.mock.calls[0][1]));
  });

  it('does not accept a speech summary as a verbatim source excerpt even when its source ID is correct', () => {
    const catalog = buildTeachingAnimationAuthoringCatalog({ adoptedOriginalSources: source }, narration,
      { partitionSourcePassages: true });
    expect(() => expandTeachingAnimationAuthoringOutput({ sourceRef: { sourceId: catalog.sourceCatalog[0].id,
      quote: '比较依据后我们能得到结论。' } }, catalog)).toThrow('来源摘录不属于原始来源');
  });

  it('compiles only an explicitly withdrawn phase subtree into the same complete states without hiding the permanent condition', () => {
    const resource = fullResource();
    resource.scene!.html = '<main class="scene"><section data-node="phase">'
      + '<p data-node="evidence">已经观察到的依据</p><p data-node="result">对应的比较结论</p></section>'
      + '<p data-node="permanent">观察实际差异</p></main>';
    resource.beats[0].states = [{ nodeId: 'phase' }, { nodeId: 'evidence' }, { nodeId: 'permanent' }];
    resource.beats[1].states = [...resource.beats[0].states, { nodeId: 'result' }];
    resource.beats.push({ id: 'retain-condition', goal: '保留后续核对依据', explanation: source, durationMs: 800,
      ...at('最后'), poses: [], states: [{ nodeId: 'permanent' }] });
    resource.exit = at('返回课件');
    resource.visualDesign!.subjects.push({ id: 'condition', label: '核对依据', kind: 'text', nodeIds: ['permanent'], sourceQuote: source });
    resource.visualDesign!.moments.push({ beatId: 'retain-condition', subjectIds: ['condition'], observe: '保留实际依据', infer: '复核原条件' });
    const compact = { ...resource, beats: resource.beats.map(({ states: _states, ...beat }, index) => ({ ...beat,
      stateChanges: index === 0 ? { show: ['phase', 'evidence', 'permanent'] }
        : index === 1 ? { show: ['result'] } : { hideSubtrees: ['phase'] } })) };
    const expected = compileManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: 'teaching-animation-v6', output: output(resource) });
    const actual = compileManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: 'teaching-animation-v6',
      teachingAnimationAuthoringVersion: authoring, output: output(compact) });
    expect(expected.issues).toEqual([]); expect(actual).toEqual(expected);
    expect(actual.teachingAnimations?.[0].beats[2].states).toEqual([{ nodeId: 'permanent' }]);
    const ordinaryHide = { ...compact, beats: compact.beats.map((beat, index) => index === 2
      ? { ...beat, stateChanges: { hide: ['phase'] } } : beat) };
    const diagnosed = compileManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: 'teaching-animation-v6',
      teachingAnimationAuthoringVersion: authoring, output: output(ordinaryHide) });
    expect(diagnosed.teachingAnimations?.[0].beats[2].states).toEqual([
      { nodeId: 'evidence' }, { nodeId: 'permanent' }, { nodeId: 'result' },
    ]);
    expect(diagnosed.issues.some(issue => issue.message.includes('受控祖先'))).toBe(true);
  });

  it.each(['ppt', 'mixed', 'animation'].flatMap(teachingSurface => [false, true].map(teacherExplanationGuidance =>
    ({ teachingSurface: teachingSurface as 'ppt' | 'mixed' | 'animation', teacherExplanationGuidance }))))(
    'restores the complete original v5 output-budget input for $teachingSurface (teacher guidance=$teacherExplanationGuidance)',
    async ({ teachingSurface, teacherExplanationGuidance }) => {
      const page: SceneOutline = { ...outline, teachingBrief: { schemaVersion: 1,
        teachingPlan: { teachingSurface } } as SceneOutline['teachingBrief'] };
      const aiCall = vi.fn().mockResolvedValue(JSON.stringify({ pageId: page.id, cues: [], teachingAnimations: [] }));
      await generateManuscriptVisualActions({ outline: page, content, narration, teachingAnimationPolicy: 'teaching-animation-v5',
        teacherExplanationGuidance, teachingSourceContext: source, aiCall });
      const [legacySystem, legacyPrompt] = aiCall.mock.calls[0];
      for (const teachingAnimationPolicy of ['teaching-animation-v5', 'teaching-animation-v6'] as const) {
        await generateManuscriptVisualActions({ outline: page, content, narration, teachingAnimationPolicy,
          teachingAnimationAuthoringVersion: authoring, teacherExplanationGuidance, teachingSourceContext: source, aiCall });
        const [system, prompt] = aiCall.mock.calls.at(-1)!;
        const reference = teachingAnimationFirstPassBudgetReference(system, prompt);
        expect(reference.system).toBe(legacySystem);
        expect(JSON.parse(reference.prompt)).toEqual(JSON.parse(legacyPrompt));
      }
    },
  );

  it.each(['source', 'unknown-source', 'early-result', 'node-kind'])(
    'retains the compact first draft when an optional repair changes %s', async failure => {
      const compact = compactResource(), candidate = structuredClone(compact);
      if (failure === 'source') candidate.visualDesign.subjects[0].sourceRef = {
        sourceId: candidate.sourceBasisRefs[0], quote: '观察实际差异',
      };
      if (failure === 'unknown-source') candidate.visualDesign.subjects[0].sourceRef = 'not-adopted';
      if (failure === 'early-result') candidate.beats[0].stateChanges.show.push('result');
      if (failure === 'node-kind') candidate.visualDesign.subjects[0].kind = 'illustration';
      const auditAnimation = vi.fn(async (resource: TeachingAnimationResource) => ({ ...await checked(resource),
        issues: ['依据区存在遮挡，需要调整几何位置'] }));
      const aiCall = vi.fn().mockResolvedValue(JSON.stringify(output(compact)));
      const repairAiCall = vi.fn().mockResolvedValue(JSON.stringify({ pageId: outline.id, repairs: [{ index: 0, resource: candidate }] }));
      const result = await generateManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: 'teaching-animation-v5',
        teachingAnimationAuthoringVersion: authoring, teachingSourceContext: source, aiCall, repairAiCall, auditAnimation });
      expect(repairAiCall).toHaveBeenCalledOnce(); expect(auditAnimation).toHaveBeenCalledOnce();
      expect(result.teachingAnimationGeneration).toMatchObject({ repairStatus: 'retained' });
      expect(result.teachingAnimations).toEqual(compileManuscriptVisualActions({ outline, content, narration,
        teachingAnimationPolicy: 'teaching-animation-v5', output: output(fullResource()) }).teachingAnimations);
      expect(result.issues.some(issue => issue.message.includes('遮挡'))).toBe(true);
    },
  );

  it.each(['mixed', 'animation'].flatMap(teachingSurface => [false, true].map(teacherExplanationGuidance =>
    ({ teachingSurface: teachingSurface as 'mixed' | 'animation', teacherExplanationGuidance }))))(
    'preserves the complete $teachingSurface repair contract and allowance (teacher guidance=$teacherExplanationGuidance)',
    async ({ teachingSurface, teacherExplanationGuidance }) => {
      const page: SceneOutline = { ...outline, teachingBrief: { schemaVersion: 1,
        teachingPlan: { teachingSurface } } as SceneOutline['teachingBrief'] };
      const repairs: Array<{ system: string; prompt: string }> = [];
      for (const planned of [false, true]) {
        const aiCall = vi.fn().mockResolvedValue(JSON.stringify(output(planned ? compactResource() : fullResource())));
        const repairAiCall = vi.fn(async (system: string, prompt: string) => {
          repairs.push({ system, prompt }); return JSON.stringify({ pageId: page.id, repairs: [] });
        });
        await generateManuscriptVisualActions({ outline: page, content, narration, teachingAnimationPolicy: 'teaching-animation-v5',
          ...(planned ? { teachingAnimationAuthoringVersion: authoring } : {}), teacherExplanationGuidance,
          teachingSourceContext: source, aiCall, repairAiCall,
          auditAnimation: async resource => ({ ...await checked(resource), issues: ['依据区间距不足'] }) });
        expect(repairAiCall).toHaveBeenCalledOnce();
      }
      const reference = teachingAnimationFirstPassBudgetReference(repairs[1].system, repairs[1].prompt);
      expect(reference.system).toBe(repairs[0].system);
      expect(reference.system.match(/LOCAL_TEACHING_ANIMATION_REPAIR:/g)).toHaveLength(1);
      expect(JSON.parse(reference.prompt)).toEqual(JSON.parse(repairs[0].prompt));
    },
  );

  it('retains the original draft and diagnostics when an invalid compact repair cannot preserve its budget reference', async () => {
    const compact = compactResource(); compact.beats[1].stateChanges.show = ['absent-node'];
    const aiCall = vi.fn().mockResolvedValue(JSON.stringify(output(compact)));
    const repairAiCall = vi.fn(async (system: string, prompt: string) => {
      teachingAnimationFirstPassBudgetReference(system, prompt);
      throw new Error('This request must never reach a provider');
    });
    const result = await generateManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: 'teaching-animation-v5',
      teachingAnimationAuthoringVersion: authoring, teachingSourceContext: source, aiCall, repairAiCall });
    expect(aiCall).toHaveBeenCalledOnce(); expect(repairAiCall).toHaveBeenCalledOnce();
    expect(result.teachingAnimationGeneration).toMatchObject({ repairStatus: 'deferred', repairFailureCode: 'LLM_ANIMATION_BUDGET_REFERENCE_UNAVAILABLE' });
    expect(result.issues.some(issue => issue.message.includes('真实data-node'))).toBe(true);
    expect(compact.beats[1].stateChanges.show).toEqual(['absent-node']);
  });

  it('can still adopt a geometry-only repair without weakening compact first-draft conservation', async () => {
    const compact = compactResource(), candidate = structuredClone(compact);
    candidate.scene!.css = candidate.scene!.css.replace('gap:24px', 'gap:28px');
    const auditAnimation = vi.fn(async (resource: TeachingAnimationResource) => ({ ...await checked(resource),
      issues: resource.scene!.css.includes('gap:24px') ? ['依据区间距不足'] : [] }));
    const aiCall = vi.fn().mockResolvedValue(JSON.stringify(output(compact)));
    const repairAiCall = vi.fn().mockResolvedValue(JSON.stringify({ pageId: outline.id, repairs: [{ index: 0, resource: candidate }] }));
    const result = await generateManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: 'teaching-animation-v5',
      teachingAnimationAuthoringVersion: authoring, teachingSourceContext: source, aiCall, repairAiCall, auditAnimation });
    expect(result.teachingAnimationGeneration).toMatchObject({ repairStatus: 'adopted' }); expect(result.issues).toEqual([]);
    expect(result.teachingAnimations?.[0].scene?.css).toContain('gap:28px'); expect(auditAnimation).toHaveBeenCalledTimes(2);
  });
});

describe('structured first-pass authoring v2', () => {
  const authoring = STRUCTURED_FIRST_PASS_TEACHING_ANIMATION_AUTHORING_VERSION;
  const checked = async (resource: TeachingAnimationResource) => ({ resourceId: resource.id, status: 'checked' as const,
    method: 'teaching-animation-player-chromium-v2' as const, framesChecked: 150, issues: [] });
  const groupedAction = { nodeIds: ['evidence', 'result'], effect: 'highlight', reason: '核对依据和对应结论', at: 0.6, durationMs: 200 };
  const fullResource = () => {
    const resource = animation();
    resource.visualIdea = resource.visualDesign!.objective;
    resource.beats[0].endSpeechAnchor = { quote: '依据', occurrence: 0 };
    resource.beats[1].actions = groupedAction.nodeIds.map(nodeId => ({ nodeId, effect: 'highlight' as const,
      reason: groupedAction.reason, at: groupedAction.at, durationMs: groupedAction.durationMs }));
    resource.beats[1].keyframes = [{ at: 0, poses: [], states: [{ nodeId: 'evidence' }] },
      { at: 0.5, poses: [], states: [{ nodeId: 'evidence' }, { nodeId: 'result' }] }];
    return resource;
  };
  const eventsResource = (resource = fullResource()) => {
    const { beats, ...rest } = resource;
    const { moments, ...design } = resource.visualDesign!;
    return { ...rest, visualDesign: design, events: beats.map((beat, index) => {
      const { beatId: _beatId, ...evidence } = moments[index];
      return { ...beat, evidence };
    }) };
  };
  const productionSources = (passage = source) => ({
    originalSources: [{ evidenceId: 'adopted-evidence', revisionId: 'adopted-revision',
      passages: [{ sourceBlockId: 'adopted-block', text: passage,
        source: { documentId: 'document-original', kind: 'textbook', provenance: '原教材页码', nodeId: 'source-node' } }] }],
    originalReferenceSources: [{ id: 'reference-original', documentFingerprint: 'reference-fingerprint', text: '比较应在同一条件下进行。' }],
    authoritativeAnchors: [{ nodeId: 'anchor-node', kind: 'comparison', provenance: '节点来源身份',
      prerequisiteNodeIds: ['prerequisite-node'], content: '生成的节点内容不是教材原文',
      sourceClaims: [{ quote: '来源主张不可独立作为原文' }], evidence: { quote: '锚点伪引文不是原文' } }],
    additionalSourceContext: { text: '教师要求', partial: false },
  });

  it.each(['teaching-animation-v5', 'teaching-animation-v6'] as const)(
    'compiles events, exact sources, states and actions to the identical complete %s resource and bindings', async teachingAnimationPolicy => {
      const explicit = fullResource(), compact = eventsResource(explicit);
      const catalog = buildTeachingAnimationAuthoringCatalog({ adoptedOriginalSources: source }, narration,
        { partitionSourcePassages: true, preserveSourceStructure: true });
      const sourceId = catalog.sourceCatalog[0].id;
      const wire = { ...compact, visualIdea: undefined, sourceBasis: undefined, sourceBasisRefs: [sourceId],
        events: compact.events.map(({ states: _states, ...event }, index) => ({ ...event,
          stateChanges: { show: index ? ['result'] : ['evidence'], hide: [] },
          ...(index ? { actions: [groupedAction] } : {}) })),
        visualDesign: { ...compact.visualDesign, subjects: compact.visualDesign.subjects.map(({ sourceQuote: _quote, ...subject }) =>
          ({ ...subject, sourceRef: sourceId })) } };
      const before = structuredClone(wire), aiCall = vi.fn().mockResolvedValue(JSON.stringify(output(wire))), repairAiCall = vi.fn();
      const expected = compileManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy, output: output(explicit) });
      const actual = await generateManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy,
        teachingAnimationAuthoringVersion: authoring, teachingSourceContext: source, aiCall, repairAiCall, auditAnimation: checked });
      expect(actual.teachingAnimations).toEqual(expected.teachingAnimations);
      expect(actual.actions).toEqual(expected.actions);
      expect(actual.actions.filter(action => action.type === 'speech').map(({ id, text }) => ({ id, text })))
        .toEqual(narration.segments.map(({ id, text }) => ({ id, text })));
      expect(actual.issues).toEqual([]); expect(wire).toEqual(before);
      expect(aiCall).toHaveBeenCalledOnce(); expect(repairAiCall).not.toHaveBeenCalled();
      expect(actual.teachingAnimationGeneration).toMatchObject({ authoringContractRevision: authoring, repairStatus: 'not-needed' });
      expect(aiCall.mock.calls[0][0]).toContain('PLANNED_FIRST_PASS_ANIMATION_V2:');
    });

  describe('explicit current-event visibility ownership', () => {
    const transientCase = () => {
      const speech: NarrationModuleOutput = { ...narration, segments: [{ ...narration.segments[0],
        text: '先看初始数据。检查循环条件。读取当前元素。判断正数分支为假。不执行本轮加法。完成本轮。返回课件。' }] };
      const original = 'xs=[2,-1,3]，当前i=1、sum=2。先检查i<3成立，再读取xs[1]=-1。因为x不大于0，本轮不执行sum+=x，sum保持2。';
      const permanent = ['condition', 'array', 'i-state', 'sum-state'];
      const transientNodeIds = ['guard-current', 'branch-false', 'skip-op'];
      const current = [[], ['guard-current'], [], ['branch-false'], ['skip-op'], []];
      const anchors = ['先看初始数据', '检查循环条件', '读取当前元素', '判断正数分支为假', '不执行本轮加法', '完成本轮'];
      const observations = ['数组、当前索引和累计值已给定', '当前条件检查为真', '读取得到x=-1', '正数分支为假', '本轮不执行加法', '当前步骤标记撤下，数据与条件仍保留'];
      const explanations = ['i=1，sum=2，数组保留原值', '1<3，允许读取当前数组元素', '读取xs[1]得到-1', '-1不大于0，不能进入正数分支', '跳过sum+=x，sum仍为2', '临时步骤结束不改变持久事实'];
      const full = animation();
      full.title = '负数一轮的条件与当前动作'; full.question = '为什么跳过加法而保留sum=2？';
      full.sourceBasis = [original]; full.visualIdea = '持久数据与条件保留，当前执行状态明确切换';
      full.manuscriptFingerprint = animationManuscriptFingerprint(speech.segments);
      full.scene = { html: '<section class="scene"><p data-node="condition">i在索引范围内才读取；仅x大于0时累加</p>'
        + '<p data-node="array">xs = [2, -1, 3]</p><p data-node="i-state">i = 1</p><p data-node="sum-state">sum = 2</p>'
        + '<p data-node="x-state">x = -1</p><p data-node="guard-current">当前：检查循环条件成立</p>'
        + '<p data-node="branch-false">当前：正数分支为假</p><p data-node="skip-op">当前：不执行sum += x</p></section>',
        css: '.scene{display:flex;flex-direction:column;gap:12px;font-size:28px;line-height:1.3}p{margin:0}' };
      full.beats = anchors.map((quote, index) => ({ id: `event-${index}`, ...at(quote), goal: observations[index],
        explanation: explanations[index], durationMs: 1500, poses: [],
        states: [...permanent, ...(index >= 2 ? ['x-state'] : []), ...current[index]].map((nodeId) => ({ nodeId })),
        ...(current[index].length ? { actions: current[index].map((nodeId) => ({ nodeId, effect: 'highlight' as const,
          reason: '突出当前正在讲授的状态', at: 0.2, durationMs: 300 })) } : {}),
        ...(index === 2 ? { keyframes: [{ at: 0, poses: [], states: permanent.map((nodeId) => ({ nodeId })) },
          { at: 0.5, poses: [], states: [...permanent, 'x-state'].map((nodeId) => ({ nodeId })) }] } : {}),
      }));
      full.exit = at('返回课件');
      full.visualDesign = { version: 'visual-evidence-v1', objective: full.visualIdea,
        subjects: [{ id: 'conditions', label: '持续可见的条件', kind: 'text', nodeIds: ['condition'], sourceQuote: original },
          { id: 'data', label: '原数组与当前变量', kind: 'data', nodeIds: ['array', 'i-state', 'sum-state'], sourceQuote: original },
          { id: 'x', label: '读取的当前元素', kind: 'data', nodeIds: ['x-state'], sourceQuote: original },
          ...transientNodeIds.map(id => ({ id, label: id, kind: 'text' as const, nodeIds: [id], sourceQuote: original }))],
        moments: full.beats.map((beat, index) => ({ beatId: beat.id,
          subjectIds: ['conditions', 'data', ...(index >= 2 ? ['x'] : []), ...current[index]],
          observe: observations[index], infer: explanations[index] })), pptComplements: [] };
      const wire = { ...eventsResource(full), transientNodeIds,
        events: eventsResource(full).events.map(({ states: _states, ...event }, index) => ({ ...event,
          stateChanges: { show: index === 0 ? [...permanent] : index === 2 ? ['x-state'] : [], hide: [] as string[] },
          transientStates: [...current[index]],
        })) };
      return { full, wire, speech, current, permanent };
    };

    it('matches complete resource/actions while current guard, branch and operation states expire and persistent facts survive', () => {
      const { full, wire, speech, current, permanent } = transientCase(), before = structuredClone(wire);
      const expected = compileManuscriptVisualActions({ outline, content, narration: speech, teachingAnimationPolicy: 'teaching-animation-v6', output: output(full) });
      const actual = compileManuscriptVisualActions({ outline, content, narration: speech, teachingAnimationPolicy: 'teaching-animation-v6',
        teachingAnimationAuthoringVersion: authoring, output: output(wire) });
      expect(expected.issues).toEqual([]); expect(expected.teachingAnimations).toHaveLength(1);
      expect(actual).toEqual(expected); expect(wire).toEqual(before);
      const playable = actual.teachingAnimations![0], reference = expected.teachingAnimations![0];
      for (const [index, beat] of playable.beats.entries()) {
        const shown = beat.states!.map(({ nodeId }) => nodeId);
        expect(shown.filter(id => wire.transientNodeIds.includes(id))).toEqual(current[index]);
        expect(permanent.every(id => shown.includes(id))).toBe(true);
        expect(shown.includes('x-state')).toBe(index >= 2);
        const samples = teachingAnimationSampleProgresses(beat, 1800);
        for (const progress of [...samples, ...samples.toReversed()])
          expect(sampleTeachingAnimationNodeStates(playable, index, progress, 1800))
            .toEqual(sampleTeachingAnimationNodeStates(reference, index, progress, 1800));
      }
      expect(playable.beats[3].states!.map(({ nodeId }) => nodeId)).not.toContain('guard-current');
      expect(playable.beats[4].states!.map(({ nodeId }) => nodeId)).not.toContain('branch-false');
      expect(playable.beats[5].states!.map(({ nodeId }) => nodeId)).not.toContain('skip-op');
    });

    it.each(['show', 'hide'] as const)('rejects original stateChanges.%s double control before visibility expansion erases its evidence', key => {
      const { wire, speech } = transientCase(); wire.events[1].stateChanges[key] = ['guard-current'];
      const before = structuredClone(wire);
      const actual = compileManuscriptVisualActions({ outline, content, narration: speech, teachingAnimationPolicy: 'teaching-animation-v6',
        teachingAnimationAuthoringVersion: authoring, output: output(wire) });
      expect(actual.teachingAnimations).toEqual([]);
      expect(actual.issues.some(issue => issue.message.includes('同时受到stateChanges和transientStates控制'))).toBe(true);
      expect(wire).toEqual(before);
    });

    it.each(['transient-root', 'controlled-ancestor'])('rejects %s subtree withdrawal that simultaneously declares its transient child visible', target => {
      const { wire, speech } = transientCase();
      const root = target === 'transient-root' ? 'guard-current' : 'status-phase';
      if (target === 'controlled-ancestor') {
        wire.scene!.html = wire.scene!.html.replace('<p data-node="guard-current">当前：检查循环条件成立</p>',
          '<section data-node="status-phase"><p data-node="guard-current">当前：检查循环条件成立</p></section>');
        wire.events[0].stateChanges.show.push('status-phase');
      }
      Object.assign(wire.events[1].stateChanges, { hideSubtrees: [root] });
      const before = structuredClone(wire);
      const actual = compileManuscriptVisualActions({ outline, content, narration: speech, teachingAnimationPolicy: 'teaching-animation-v6',
        teachingAnimationAuthoringVersion: authoring, output: output(wire) });
      expect(actual.teachingAnimations).toEqual([]);
      expect(actual.issues.some(issue => issue.message.includes('收起的子树仍在transientStates中声明可见'))).toBe(true);
      expect(wire).toEqual(before);
    });

    it('permits an explicit empty current set when withdrawing a phase and exactly preserves the complete final resource/actions', () => {
      const { wire, full, speech, permanent, current } = transientCase();
      wire.scene!.html = wire.scene!.html.replace('<p data-node="guard-current">当前：检查循环条件成立</p>',
        '<section data-node="status-phase"><p data-node="guard-current">当前：检查循环条件成立</p></section>');
      full.scene!.html = wire.scene!.html;
      wire.events[0].stateChanges.show.push('status-phase');
      Object.assign(wire.events[5].stateChanges, { hideSubtrees: ['status-phase'] });
      full.beats.forEach((beat, index) => {
        beat.states = [...permanent, ...(index < 5 ? ['status-phase'] : []), ...(index >= 2 ? ['x-state'] : []), ...current[index]]
          .map((nodeId) => ({ nodeId }));
      });
      const before = structuredClone(wire);
      const expected = compileManuscriptVisualActions({ outline, content, narration: speech, teachingAnimationPolicy: 'teaching-animation-v6', output: output(full) });
      const actual = compileManuscriptVisualActions({ outline, content, narration: speech, teachingAnimationPolicy: 'teaching-animation-v6',
        teachingAnimationAuthoringVersion: authoring, output: output(wire) });
      expect(expected.issues).toEqual([]); expect(expected.teachingAnimations).toHaveLength(1);
      expect(actual).toEqual(expected); expect(wire).toEqual(before);
      const finalStates = actual.teachingAnimations![0].beats[5].states!.map(({ nodeId }) => nodeId);
      expect(finalStates).toEqual([...permanent, 'x-state']);
    });

    it.each(['resource-only', 'beat-only', 'both'])('does not interpret or silently discard %s transient declarations under old v1', declarations => {
      const { full, speech } = transientCase();
      const input = { ...full, ...(declarations !== 'beat-only' ? { transientNodeIds: ['guard-current'] } : {}),
        beats: full.beats.map(beat => ({ ...beat, ...(declarations !== 'resource-only' ? { transientStates: [] } : {}) })) };
      const before = structuredClone(input);
      const actual = compileManuscriptVisualActions({ outline, content, narration: speech, teachingAnimationPolicy: 'teaching-animation-v6',
        teachingAnimationAuthoringVersion: PLANNED_FIRST_PASS_TEACHING_ANIMATION_AUTHORING_VERSION, output: output(input) });
      expect(actual.teachingAnimations).toEqual([]);
      expect(actual.issues.some(issue => issue.message.includes('不支持events或临时状态声明'))).toBe(true);
      expect(input).toEqual(before);
    });
  });

  it.each([false, true])('does not reinterpret events or silently accept them beside valid beats in an old v1 checkpoint (beats=%j)', withBeats => {
    const input = withBeats ? { ...fullResource(), events: eventsResource().events } : eventsResource();
    const before = structuredClone(input);
    const result = compileManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: 'teaching-animation-v6',
      teachingAnimationAuthoringVersion: PLANNED_FIRST_PASS_TEACHING_ANIMATION_AUTHORING_VERSION, output: output(input) });
    expect(result.teachingAnimations).toEqual([]);
    expect(result.issues.some(issue => /事件|events/.test(issue.message))).toBe(true);
    expect(input).toEqual(before);
  });

  it.each(['duplicate-event', 'unknown-subject', 'missing-evidence', 'conflicting-beats', 'conflicting-moments'])(
    'keeps an invalid %s event response from being swallowed by the old resource parser', failure => {
      const input = eventsResource();
      if (failure === 'duplicate-event') input.events[1].id = input.events[0].id;
      if (failure === 'unknown-subject') input.events[1].evidence.subjectIds = ['not-a-design-subject'];
      if (failure === 'missing-evidence') Reflect.deleteProperty(input.events[1], 'evidence');
      if (failure === 'conflicting-beats') Object.assign(input, { beats: fullResource().beats });
      if (failure === 'conflicting-moments') Object.assign(input.visualDesign, { moments: fullResource().visualDesign!.moments });
      const before = structuredClone(input);
      const result = compileManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: 'teaching-animation-v6',
        teachingAnimationAuthoringVersion: authoring, output: output(input) });
      expect(result.teachingAnimations).toEqual([]);
      expect(result.issues.some(issue => issue.message.includes('不能忽略未展开事件'))).toBe(true);
      expect(input).toEqual(before);
    });

  it.each([
    { name: 'mechanism', source: '开关闭合时回路接通；断开时回路不连通。', givenKind: 'illustration', resultKind: 'illustration',
      given: '<div data-node="evidence"><svg viewBox="0 0 240 100" width="240" height="100"><path d="M20 20H100M140 20H220V80H20Z" fill="none" stroke="#123456"/></svg></div>',
      result: '<div data-node="result"><svg viewBox="0 0 240 100" width="240" height="100"><path d="M20 20H220V80H20Z" fill="none" stroke="#123456"/></svg></div>',
      observe: ['断开的开关保留缺口', '闭合开关后路径连续'], infer: ['断开时回路不连通', '闭合后形成接通的回路'] },
    { name: 'code', source: 'ready为true时，if分支将n从0赋为1。', givenKind: 'code', resultKind: 'data',
      given: '<pre data-node="evidence"><code>const ready = true;\nlet n = 0;\nif (ready) {\n  n = 1;\n}</code></pre>',
      result: '<p data-node="result">分支执行后 n = 1</p>', observe: ['ready为true，n初值为0', '条件为真后执行赋值，n变成1'],
      infer: ['分支依据已经给定的布尔条件', '赋值发生在条件成立之后'] },
    { name: 'formula', source: '2(x+3)=14两边同除非零数2，得到x+3=7。', givenKind: 'formula', resultKind: 'formula',
      given: '<div data-node="evidence"><p>除数2不为零</p><div data-math="2(x+3)=14"></div></div>',
      result: '<div data-node="result" data-math="x+3=7"></div>', observe: ['原等式和非零除数2同时可见', '原等式和同除后的等式对应'],
      infer: ['非零除数允许两边同除', '两边同除2保持等式成立'] },
    { name: 'comparison', source: '在相同条件下，甲的记录值3大于乙的记录值2。', givenKind: 'data', resultKind: 'text',
      given: '<table data-node="evidence"><tbody><tr><td>同一条件</td><td>甲：3</td><td>乙：2</td></tr></tbody></table>',
      result: '<p data-node="result">同一条件下，3大于2</p>', observe: ['两项记录处于相同条件', '同时对照原记录3和2'],
      infer: ['比较依据来自给定的同条件记录', '记录支持甲大于乙的结论'] },
  ] as const)('preserves $name facts, evidence, actions and playback when the author explicitly reuses observation/inference as omitted labels', scenario => {
    const speech: NarrationModuleOutput = { ...narration, segments: [{ ...narration.segments[0],
      text: '先看初始条件。现在观察变化。最后返回课件。' }] };
    const explicit = fullResource();
    explicit.sourceBasis = [scenario.source]; explicit.manuscriptFingerprint = animationManuscriptFingerprint(speech.segments);
    explicit.scene!.html = `<section class="scene">${scenario.given}${scenario.result}</section>`;
    explicit.beats.forEach((beat, index) => {
      beat.speechAnchor = { quote: index ? '现在观察变化' : '先看初始条件', occurrence: 0 };
      beat.goal = scenario.observe[index]; beat.explanation = scenario.infer[index]; delete beat.endSpeechAnchor;
    });
    explicit.visualDesign!.subjects.forEach((subject, index) => {
      subject.kind = index ? scenario.resultKind : scenario.givenKind; subject.sourceQuote = scenario.source;
    });
    explicit.visualDesign!.moments.forEach((moment, index) => {
      moment.observe = scenario.observe[index]; moment.infer = scenario.infer[index];
    });
    const wire = eventsResource(explicit);
    wire.events.forEach(event => { Reflect.deleteProperty(event, 'goal'); Reflect.deleteProperty(event, 'explanation'); });
    const before = structuredClone(wire);
    const expected = compileManuscriptVisualActions({ outline, content, narration: speech, teachingAnimationPolicy: 'teaching-animation-v6', output: output(explicit) });
    const actual = compileManuscriptVisualActions({ outline, content, narration: speech, teachingAnimationPolicy: 'teaching-animation-v6',
      teachingAnimationAuthoringVersion: authoring, output: output(wire) });
    expect(expected.teachingAnimations).toHaveLength(1); expect(expected.issues).toEqual([]);
    expect(actual).toEqual(expected); expect(wire).toEqual(before);
    const playable = actual.teachingAnimations![0], reference = expected.teachingAnimations![0];
    for (const [index, beat] of playable.beats.entries()) {
      const samples = teachingAnimationSampleProgresses(beat, 1600);
      for (const progress of [...samples, ...samples.toReversed()])
        expect(sampleTeachingAnimationNodeStates(playable, index, progress, 1600))
          .toEqual(sampleTeachingAnimationNodeStates(reference, index, progress, 1600));
    }
  });

  it('indexes only typed original passages and reference text in the actual production JSON envelope', () => {
    const originals = productionSources();
    const sourceEvidence = { adoptedOriginalSources: JSON.stringify(originals),
      explanationNodes: [{ id: 'generated-node', kind: 'mechanism', provenance: { sourceId: 'metadata-only-id' },
        prerequisiteNodeIds: ['prior-node'], content: '节点解释内容', sourceClaims: ['节点来源主张'], evidence: { quote: '节点伪引文' } }],
      sourceClaims: [{ text: '根级来源主张' }], evidence: [{ quote: '根级伪引文' }], conditions: ['教学条件上下文'] };
    const before = structuredClone(sourceEvidence);
    const catalog = buildTeachingAnimationAuthoringCatalog(sourceEvidence, narration,
      { partitionSourcePassages: true, preserveSourceStructure: true });
    expect(catalog.sourceEvidenceEncoding).toBe('adopted-original-json-v1');
    expect(catalog.sourceCatalog.map(({ text }) => text)).toEqual([source, originals.originalReferenceSources[0].text]);
    const compact = catalog.sourceEvidence as typeof sourceEvidence & { adoptedOriginalSources: Record<string, unknown> };
    const ids = new Map(catalog.sourceCatalog.map(({ text, id }) => [text, id]));
    expect(compact).toEqual({ ...sourceEvidence, adoptedOriginalSources: { ...originals,
      originalSources: [{ ...originals.originalSources[0], passages: [{ ...originals.originalSources[0].passages[0], text: { sourceId: ids.get(source) } }] }],
      originalReferenceSources: [{ ...originals.originalReferenceSources[0], text: { sourceId: ids.get(originals.originalReferenceSources[0].text) } }],
    } });
    expect(sourceEvidence).toEqual(before);
    expect(compact.explanationNodes).toBe(sourceEvidence.explanationNodes);
  });

  it.each([
    ['single source identity', JSON.stringify({ sourceId: 'upstream-context-identity' })],
    ['source identity list', JSON.stringify({ sourceIds: ['upstream-context-identity'] })],
    ['arbitrary quote fields', JSON.stringify({ text: '上下文正文', quote: '不是已采用原文' })],
    ['non-array source metadata', JSON.stringify({ originalSources: '来源身份', originalReferenceSources: null })],
    ['pretty context JSON', JSON.stringify({ sourceId: 'upstream-context-identity', context: '教师要求' }, null, 2)],
    ['array context', JSON.stringify([{ text: '上下文数组，不是原文目录' }])],
    ['scalar context', JSON.stringify('上下文字符串，不是原文目录')],
    ['null context', 'null'],
  ])('keeps unknown %s verbatim as context without mistaking its keys for source references', async (_label, teachingSourceContext) => {
    const catalog = buildTeachingAnimationAuthoringCatalog({ adoptedOriginalSources: teachingSourceContext }, narration,
      { partitionSourcePassages: true, preserveSourceStructure: true });
    expect(catalog.sourceCatalog).toEqual([]);
    expect(catalog.sourceEvidence).toEqual({ adoptedOriginalSources: teachingSourceContext });
    expect(catalog.sourceEvidenceEncoding).toBeUndefined();

    const aiCall = vi.fn().mockResolvedValue(JSON.stringify({ pageId: outline.id, cues: [], teachingAnimations: [] }));
    await generateManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: 'teaching-animation-v5',
      teachingSourceContext, aiCall });
    await generateManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: 'teaching-animation-v6',
      teachingAnimationAuthoringVersion: PLANNED_FIRST_PASS_TEACHING_ANIMATION_AUTHORING_VERSION, teachingSourceContext, aiCall });
    await generateManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: 'teaching-animation-v6',
      teachingAnimationAuthoringVersion: authoring, teachingSourceContext, aiCall });
    const [system, prompt] = aiCall.mock.calls[2], request = JSON.parse(prompt);
    expect(request.sourceCatalog).toEqual([]);
    expect(request.sourceEvidence.adoptedOriginalSources).toBe(teachingSourceContext);
    expect(request.sourceEvidenceEncoding).toBeUndefined();
    const reference = teachingAnimationFirstPassBudgetReference(system, prompt);
    expect(reference.system).toBe(aiCall.mock.calls[0][0]);
    expect(reference.prompt).toBe(aiCall.mock.calls[0][1]);
    expect(reference.additionalReferences).toEqual([{ system: aiCall.mock.calls[1][0], prompt: aiCall.mock.calls[1][1] }]);
  });

  it.each([false, true])('preserves source-like metadata in a typed envelope and its exact budget references (partial=%j)', async partial => {
    const sourceId = buildTeachingAnimationAuthoringCatalog({ adoptedOriginalSources: source }, narration,
      { partitionSourcePassages: true, preserveSourceStructure: true }).sourceCatalog[0].id;
    const originals = { ...productionSources(), sourceId: 'upstream-context-identity', sourceIds: ['upstream-context-identity'],
      additionalSourceContext: { text: '教师要求保持原样', partial, sourceId, nested: { sourceIds: [sourceId] } } };
    const teachingSourceContext = JSON.stringify(originals);
    const catalog = buildTeachingAnimationAuthoringCatalog({ adoptedOriginalSources: teachingSourceContext }, narration,
      { partitionSourcePassages: true, preserveSourceStructure: true });
    expect(catalog.sourceCatalog.map(({ text }) => text)).toEqual([source, originals.originalReferenceSources[0].text]);
    const compact = catalog.sourceEvidence as { adoptedOriginalSources: typeof originals };
    expect(compact.adoptedOriginalSources.sourceId).toBe(originals.sourceId);
    expect(compact.adoptedOriginalSources.sourceIds).toEqual(originals.sourceIds);
    expect(compact.adoptedOriginalSources.additionalSourceContext).toEqual(originals.additionalSourceContext);

    const aiCall = vi.fn().mockResolvedValue(JSON.stringify({ pageId: outline.id, cues: [], teachingAnimations: [] }));
    await generateManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: 'teaching-animation-v5',
      teachingSourceContext, aiCall });
    await generateManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: 'teaching-animation-v6',
      teachingAnimationAuthoringVersion: PLANNED_FIRST_PASS_TEACHING_ANIMATION_AUTHORING_VERSION, teachingSourceContext, aiCall });
    await generateManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: 'teaching-animation-v6',
      teachingAnimationAuthoringVersion: authoring, teachingSourceContext, aiCall });
    const reference = teachingAnimationFirstPassBudgetReference(aiCall.mock.calls[2][0], aiCall.mock.calls[2][1]);
    expect(reference.system).toBe(aiCall.mock.calls[0][0]);
    expect(reference.prompt).toBe(aiCall.mock.calls[0][1]);
    expect(reference.additionalReferences).toEqual([{ system: aiCall.mock.calls[1][0], prompt: aiCall.mock.calls[1][1] }]);
    expect(JSON.parse(reference.prompt).sourceEvidence.adoptedOriginalSources).toBe(teachingSourceContext);
  });

  it.each(['canonical', 'pretty', 'long-unicode'] as const)('restores the exact full v5 system and prompt with %s adopted evidence', async encoding => {
    const prefix = '  必须保留完整条件和步骤。\r\n';
    const longPassage = prefix + '甲'.repeat(3999 - prefix.length) + '🙂\r\n' + '另一项必要条件。\n'.repeat(650) + '完整结论。  ';
    const originals = productionSources(encoding === 'long-unicode' ? longPassage : source);
    const teachingSourceContext = JSON.stringify(originals, null, encoding === 'pretty' ? 2 : undefined);
    const page: SceneOutline = { ...outline, semanticSourceClaims: [{ quote: '上下文来源主张' }] as unknown as SceneOutline['semanticSourceClaims'],
      teachingBrief: { schemaVersion: 1, evidence: [{ quote: '上下文伪引文' }], authoring: { nodes: [{ id: 'explanation-node',
        kind: 'comparison', prerequisiteNodeIds: ['prior-node'], provenance: { sourceId: 'metadata-only-id' }, content: '生成的上下文' }] } } as unknown as SceneOutline['teachingBrief'] };
    const aiCall = vi.fn().mockResolvedValue(JSON.stringify({ pageId: outline.id, cues: [], teachingAnimations: [] }));
    await generateManuscriptVisualActions({ outline: page, content, narration, teachingAnimationPolicy: 'teaching-animation-v5',
      teachingSourceContext, aiCall });
    const [legacySystem, legacyPrompt] = aiCall.mock.calls[0];
    await generateManuscriptVisualActions({ outline: page, content, narration, teachingAnimationPolicy: 'teaching-animation-v6',
      teachingAnimationAuthoringVersion: PLANNED_FIRST_PASS_TEACHING_ANIMATION_AUTHORING_VERSION, teachingSourceContext, aiCall });
    const [previousSystem, previousPrompt] = aiCall.mock.calls[1];
    await generateManuscriptVisualActions({ outline: page, content, narration, teachingAnimationPolicy: 'teaching-animation-v6',
      teachingAnimationAuthoringVersion: authoring, teachingSourceContext, aiCall });
    const [system, prompt] = aiCall.mock.calls[2];
    const request = JSON.parse(prompt);
    expect(request.sourceCatalog.every((entry: { text: string }) => entry.text.length <= 4000)).toBe(true);
    const reference = teachingAnimationFirstPassBudgetReference(system, prompt);
    expect(reference.system).toBe(legacySystem); expect(reference.prompt).toBe(legacyPrompt);
    expect(reference.additionalReferences).toEqual([{ system: previousSystem, prompt: previousPrompt }]);
    expect(JSON.parse(reference.prompt).sourceEvidence.adoptedOriginalSources).toBe(teachingSourceContext);
    if (encoding === 'pretty') {
      expect(request.sourceEvidence.adoptedOriginalSources).toBe(teachingSourceContext);
      expect(request.sourceEvidenceEncoding).toBeUndefined();
    } else expect(request.sourceEvidenceEncoding).toBe('adopted-original-json-v1');
    if (encoding === 'long-unicode') {
      const indexed = request.sourceEvidence.adoptedOriginalSources.originalSources[0].passages[0].text;
      const entries = new Map<string, string>(request.sourceCatalog.map(({ id, text }: { id: string; text: string }) => [id, text]));
      const restored = indexed.sourceIds.map((id: string) => entries.get(id)).join('');
      expect(new TextEncoder().encode(restored)).toEqual(new TextEncoder().encode(longPassage));
      expect(request.sourceCatalog.every(({ text }: { text: string }) => !/^[\udc00-\udfff]|[\ud800-\udbff]$/.test(text))).toBe(true);
    }
  });

  it('reuses valid saved subphrase anchors with exact repeated occurrences and preserves their complete v5 repair allowance', async () => {
    const speech: NarrationModuleOutput = { ...narration, segments: [{ ...narration.segments[0],
      text: '先看依据。再核对依据。最后返回课件。', anchors: [
        { id: 'native-first', semanticId: 'given', quote: '依据', occurrence: 0 },
        { id: 'native-second', semanticId: 'compare', quote: '依据', occurrence: 1 },
        { id: 'native-duplicate', semanticId: 'duplicate', quote: '依据', occurrence: 1 },
        { id: 'native-clause-duplicate', semanticId: 'clause', quote: '先看依据。' },
        { id: 'invalid-text', semanticId: 'invalid', quote: '不存在的短语' },
        { id: 'invalid-occurrence', semanticId: 'invalid', quote: '依据', occurrence: 2 },
        { id: 'invalid-negative', semanticId: 'invalid', quote: '依据', occurrence: -1 },
      ] }] };
    const before = structuredClone(speech);
    const catalog = buildTeachingAnimationAuthoringCatalog({ adoptedOriginalSources: source }, speech,
      { partitionSourcePassages: true, preserveSourceStructure: true });
    const native = catalog.anchorCatalog.filter(({ speechAnchor }) => speechAnchor.quote === '依据');
    expect(native.map(({ speechAnchor }) => speechAnchor)).toEqual([{ quote: '依据', occurrence: 0 }, { quote: '依据', occurrence: 1 }]);
    expect(new Set(catalog.anchorCatalog.map(({ id }) => id)).size).toBe(catalog.anchorCatalog.length);
    expect(catalog.anchorCatalog.filter(({ speechAnchor }) => speechAnchor.quote === '先看依据。')).toHaveLength(1);
    expect(catalog.anchorCatalog.some(({ speechAnchor }) => speechAnchor.quote === '不存在的短语')).toBe(false);
    const explicit = fullResource();
    explicit.manuscriptFingerprint = animationManuscriptFingerprint(speech.segments);
    explicit.beats.forEach((beat, index) => { beat.speechAnchor = { quote: '依据', occurrence: index }; delete beat.endSpeechAnchor; });
    const wire = eventsResource(explicit);
    wire.events.forEach((event, index) => {
      Reflect.deleteProperty(event, 'speechId'); Reflect.deleteProperty(event, 'speechAnchor');
      Object.assign(event, { anchorId: native[index].id });
    });
    const repairs: { system: string; prompt: string }[] = [];
    for (const version of ['legacy', 'v1', 'v2'] as const) {
      const structured = version === 'v2';
      const aiCall = vi.fn().mockResolvedValue(JSON.stringify(output(structured ? wire : explicit)));
      const repairAiCall = vi.fn(async (system: string, prompt: string) => {
        repairs.push({ system, prompt }); return JSON.stringify({ pageId: outline.id, repairs: [] });
      });
      const result = await generateManuscriptVisualActions({ outline, content, narration: speech, teachingAnimationPolicy: 'teaching-animation-v5',
        ...(version !== 'legacy' ? { teachingAnimationAuthoringVersion: structured ? authoring : PLANNED_FIRST_PASS_TEACHING_ANIMATION_AUTHORING_VERSION } : {}),
        teachingSourceContext: source, aiCall, repairAiCall,
        auditAnimation: async resource => ({ ...await checked(resource), issues: ['真实画面间距需核对'] }) });
      expect(aiCall).toHaveBeenCalledOnce(); expect(repairAiCall).toHaveBeenCalledOnce();
      expect(result.teachingAnimations).toHaveLength(1);
      expect(result.teachingAnimations![0].beats.map(({ speechAnchor }) => speechAnchor)).toEqual(native.map(({ speechAnchor }) => speechAnchor));
      if (structured) {
        const request = JSON.parse(aiCall.mock.calls[0][1]);
        expect(request.anchorCatalog.flatMap((group: { anchors: { id: string }[] }) => group.anchors).map(({ id }: { id: string }) => id))
          .toEqual(catalog.anchorCatalog.map(({ id }) => id));
        expect(JSON.parse(repairs.at(-1)!.prompt).repairTargets[0].resource.events.map(({ anchorId }: { anchorId: string }) => anchorId))
          .toEqual(native.map(({ id }) => id));
      } else if (version === 'v1') {
        const request = JSON.parse(aiCall.mock.calls[0][1]);
        expect(request.anchorCatalog.flatMap((group: { anchors: { quote: string }[] }) => group.anchors)
          .some(({ quote }: { quote: string }) => quote === '依据')).toBe(false);
      }
    }
    const reference = teachingAnimationFirstPassBudgetReference(repairs[2].system, repairs[2].prompt);
    expect(reference.system).toBe(repairs[0].system);
    expect(reference.system.match(/LOCAL_TEACHING_ANIMATION_REPAIR:/g)).toHaveLength(1);
    expect(JSON.parse(reference.prompt)).toEqual(JSON.parse(repairs[0].prompt));
    expect(reference.additionalReferences?.[0].system).toBe(repairs[1].system);
    expect(JSON.parse(reference.additionalReferences![0].prompt)).toEqual(JSON.parse(repairs[1].prompt));
    expect(speech).toEqual(before);
  });

  it('keeps exact speech quotes legal while excluding source excerpts and lesson-specific execution instructions', () => {
    for (const singlePass of [false, true]) {
      const rules = structuredFirstPassTeachingAnimationRules(singlePass).join('\n\n');
      expect(rules).toContain('Do not author sourceBasis, sourceQuote, sourceRef.quote or another source excerpt');
      expect(rules).toContain('Exact speechAnchor.quote IS permitted');
      expect(rules).toContain('pre-test or post-test loops, continue/break');
      expect(rules).toContain('never insert a guard, increment or addition absent from that code');
      expect(rules).not.toContain('Do not write sourceBasis, sourceQuote, quote, or your own excerpt');
      expect(rules).not.toMatch(/i\+\+|sum\s*=\s*2|for\s*\(/);
    }
    const input = eventsResource();
    const result = compileManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: 'teaching-animation-v6',
      teachingAnimationAuthoringVersion: authoring, output: output(input) });
    expect(result.issues).toEqual([]);
    expect(result.teachingAnimations?.[0].beats[0].speechAnchor).toEqual(at('先看依据').speechAnchor);
    expect(result.teachingAnimations?.[0].beats[0].endSpeechAnchor).toEqual({ quote: '依据', occurrence: 0 });
  });

  it.each([false, true])('states both exact exit bindings after the complete readable conclusion (singlePass=%j)', singlePass => {
    const rules = structuredFirstPassTeachingAnimationRules(singlePass).join('\n\n');
    expect(rules).toContain('exit is {anchorId} OR {speechId,speechAnchor:{quote,occurrence}}');
    expect(rules).toContain('at a later exact saved phrase, strictly AFTER the final event and its full conclusion');
    expect(rules).toContain('keep that conclusion readable before returning to PPT');
  });
});

function successiveResources() {
  const first = animation(), second = animation();
  first.beats = first.beats.slice(0, 1);
  first.exit = at('再比较差异');
  first.visualDesign!.subjects = first.visualDesign!.subjects.slice(0, 1);
  first.visualDesign!.moments = first.visualDesign!.moments.slice(0, 1);
  first.scene!.html = first.scene!.html.replace('<p data-node="result">对应的比较结论</p>', '');
  second.beats = second.beats.slice(1);
  second.visualDesign!.moments = second.visualDesign!.moments.slice(1);
  return [first, second];
}

describe('source-grounded visual evidence v4', () => {
  it('targets a diagnosed resource by stable identity without repairing a healthy resource with the same title', async () => {
    const [first, healthy] = successiveResources();
    const broken = structuredClone(first); broken.scene!.css = broken.scene!.css.replace('32px', '23px');
    const raw = { pageId: outline.id, cues: [], teachingAnimations: [broken, healthy] };
    const before = structuredClone(raw);
    const initial = compileManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: 'teaching-animation-v4', output: raw });
    const aiCall = vi.fn().mockResolvedValueOnce(JSON.stringify(raw))
      .mockResolvedValueOnce(JSON.stringify({ pageId: outline.id, repairs: [{ index: 0, resource: first }] }));
    const result = await generateManuscriptVisualActions({ outline, content, narration,
      teachingAnimationPolicy: 'teaching-animation-v4', teachingSourceContext: source, aiCall });
    expect(JSON.parse(aiCall.mock.calls[1][1]).repairTargets.map(({ index }: { index: number }) => index)).toEqual([0]);
    expect(result.issues).toEqual([]);
    expect(result.teachingAnimations).toHaveLength(2);
    expect(result.teachingAnimations?.[1]).toEqual(initial.teachingAnimations?.[0]);
    expect(result.actions).toEqual(initial.actions);
    expect(raw).toEqual(before);
  });

  it('adopts a genuine partial improvement when a sibling retains the same diagnostic text', async () => {
    const resources = successiveResources();
    const broken = resources.map((resource) => ({ ...resource, scene: { ...resource.scene!, css: resource.scene!.css.replace('32px', '23px') } }));
    const raw = { pageId: outline.id, cues: [], teachingAnimations: broken };
    const initial = compileManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: 'teaching-animation-v4', output: raw });
    const aiCall = vi.fn().mockResolvedValueOnce(JSON.stringify(raw))
      .mockResolvedValueOnce(JSON.stringify({ pageId: outline.id, repairs: [{ index: 0, resource: resources[0] }] }));
    const result = await generateManuscriptVisualActions({ outline, content, narration,
      teachingAnimationPolicy: 'teaching-animation-v4', teachingSourceContext: source, aiCall });
    expect(JSON.parse(aiCall.mock.calls[1][1]).repairTargets.map(({ index }: { index: number }) => index)).toEqual([0, 1]);
    expect(result.teachingAnimations).toHaveLength(1);
    expect(result.teachingAnimations?.[0].id).toBe(`${outline.id}:teaching-animation-0001`);
    expect(result.issues).toEqual(initial.issues.filter((issue) => issue.id.startsWith(`${outline.id}:teaching-animation-0002:`)));
    expect(result.issues.length).toBeGreaterThan(0);
    expect(result.actions).toEqual(initial.actions);
  });

  it('keeps a fallback cue without spending repair calls on resources with matching titles', async () => {
    const raw = { pageId: outline.id, cues: [{ type: 'spotlight', target: { elementId: 'ppt-evidence' }, ...at('先看依据') }],
      teachingAnimations: successiveResources() };
    const initial = compileManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: 'teaching-animation-v4', output: raw });
    const aiCall = vi.fn().mockResolvedValueOnce(JSON.stringify(raw)).mockResolvedValue(JSON.stringify({ pageId: outline.id, repairs: [] }));
    const result = await generateManuscriptVisualActions({ outline, content, narration,
      teachingAnimationPolicy: 'teaching-animation-v4', teachingSourceContext: source, aiCall });
    expect(aiCall).toHaveBeenCalledOnce();
    expect(result).toMatchObject(initial);
    expect(result.issues.some((issue) => issue.id.endsWith(':animation-hidden'))).toBe(false);
    expect(result.actions.some((action) => action.type === 'spotlight')).toBe(true);
  });

  it('rejects a repair that reduces message counts by transferring a binding failure to another resource', async () => {
    const [first, second] = successiveResources();
    second.beats[0].id = first.beats[0].id;
    second.beats[0].goal = first.beats[0].goal;
    second.visualDesign!.moments[0].beatId = first.beats[0].id;
    const brokenFirst = structuredClone(first), brokenSecond = structuredClone(second);
    brokenFirst.beats[0].speechAnchor = { quote: '不存在的开始短语', occurrence: 0 };
    brokenSecond.beats[0].endSpeechAnchor = { quote: '不存在的结束短语', occurrence: 0 };
    const transferred = structuredClone(second);
    transferred.beats[0].speechAnchor = brokenFirst.beats[0].speechAnchor;
    const raw = { pageId: outline.id, cues: [], teachingAnimations: [brokenFirst, brokenSecond] };
    const initial = compileManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: 'teaching-animation-v4', output: raw });
    const candidate = compileManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: 'teaching-animation-v4',
      output: { ...raw, teachingAnimations: [first, transferred] } });
    expect(candidate.issues.length).toBeLessThan(initial.issues.length);
    expect(candidate.issues.every((issue) => initial.issues.some((old) => old.message === issue.message))).toBe(true);
    const aiCall = vi.fn().mockResolvedValueOnce(JSON.stringify(raw))
      .mockResolvedValueOnce(JSON.stringify({ pageId: outline.id, repairs: [{ index: 0, resource: first }, { index: 1, resource: transferred }] }));
    const result = await generateManuscriptVisualActions({ outline, content, narration,
      teachingAnimationPolicy: 'teaching-animation-v4', teachingSourceContext: source, aiCall });
    expect(aiCall).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject(initial);
  });

  it('preserves the actual animation exit and its fallback PPT cue without needless local repair', async () => {
    const [resource] = successiveResources(); resource.exit = at('最后返回课件');
    const repaired = structuredClone(resource); repaired.exit = at('再比较差异');
    const raw = { pageId: outline.id, cues: [{ type: 'spotlight', target: { elementId: 'ppt-evidence' }, ...at('再比较差异') }], teachingAnimations: [resource] };
    const aiCall = vi.fn().mockResolvedValueOnce(JSON.stringify(raw))
      .mockResolvedValueOnce(JSON.stringify({ pageId: outline.id, repairs: [{ index: 0, resource: repaired }] }));
    const result = await generateManuscriptVisualActions({ outline, content, narration,
      teachingAnimationPolicy: 'teaching-animation-v4', teachingSourceContext: source, aiCall });
    expect(aiCall).toHaveBeenCalledOnce();
    expect(result.issues).toEqual([]);
    expect(result.actions.some((action) => action.type === 'spotlight')).toBe(true);
    expect(result.teachingAnimations?.[0].exit).toEqual(resource.exit);
  });

  it('keeps truthful textual evidence legal without forced artwork or motion and restores the same design', async () => {
    const resource = animation();
    const aiCall = vi.fn().mockResolvedValue(JSON.stringify(output(resource)));
    const result = await generateManuscriptVisualActions({ outline, content, narration,
      teachingAnimationPolicy: 'teaching-animation-v4', teachingSourceContext: source, aiCall });
    expect(aiCall).toHaveBeenCalledOnce();
    expect(result.issues).toEqual([]);
    expect(result.teachingAnimations?.[0].visualDesign).toEqual(resource.visualDesign);
    expect(restoreTeachingAnimationResources(result.teachingAnimations, result.actions, 'teaching-animation-v4')).toEqual(result.teachingAnimations);
    expect(result.actions).toEqual([{ id: 'saved', type: 'speech', text }]);
    expect(result.teachingAnimations?.[0].beats.every((beat) => beat.actions === undefined)).toBe(true);
  });

  it('retains a playable draft and real diagnosis when the design is missing, without migrating an old pin', () => {
    const resource = animation(); delete resource.visualDesign;
    const old = compile(resource, 'teaching-animation-v3'), current = compile(resource);
    expect(old.issues).toEqual([]);
    expect(current.issues.some((issue) => issue.message.includes('视觉证据设计'))).toBe(true);
    expect(current.teachingAnimations).toEqual(old.teachingAnimations);
    expect(current.actions).toEqual(old.actions);
  });

  it('fills only the v4 task-owned missing action marker without changing the submitted draft', () => {
    const resource = animation(); delete resource.actionPolicy;
    const original = structuredClone(resource);
    const result = compile(resource);
    expect(result.issues).toEqual([]);
    expect(result.teachingAnimations?.[0].actionPolicy).toBe('authored-v1');
    expect(restoreTeachingAnimationResources(result.teachingAnimations, result.actions, 'teaching-animation-v4')).toEqual(result.teachingAnimations);
    expect(resource).toEqual(original);
    expect(compile(resource, 'teaching-animation-v3').teachingAnimations).toEqual([]);
  });

  it('reuses an omitted v4 visual idea from its complete valid design without a repair or input mutation', async () => {
    const raw: Record<string, unknown> = { ...animation() }; delete raw.visualIdea;
    const original = structuredClone(raw);
    const aiCall = vi.fn().mockResolvedValue(JSON.stringify(output(raw)));
    const result = await generateManuscriptVisualActions({ outline, content, narration,
      teachingAnimationPolicy: 'teaching-animation-v4', teachingSourceContext: source, aiCall });
    expect(aiCall).toHaveBeenCalledOnce();
    expect(result.issues).toEqual([]);
    expect(result.teachingAnimations?.[0].visualIdea).toBe(animation().visualDesign!.objective);
    expect(result.teachingAnimations?.[0].scene).toEqual(compile(animation()).teachingAnimations?.[0].scene);
    expect(result.teachingAnimations?.[0].beats).toEqual(compile(animation()).teachingAnimations?.[0].beats);
    expect(result.actions).toEqual([{ id: 'saved', type: 'speech', text }]);
    expect(restoreTeachingAnimationResources(result.teachingAnimations, result.actions, 'teaching-animation-v4')).toEqual(result.teachingAnimations);
    expect(raw).toEqual(original);
    expect(compile(raw, 'teaching-animation-v3').teachingAnimations).toEqual([]);
  });

  it.each(['', '   ', 7, null, false, undefined])('keeps an explicitly invalid visualIdea=%s diagnosed instead of overwriting it', (visualIdea) => {
    const raw = { ...animation(), visualIdea };
    const original = structuredClone(raw);
    const result = compile(raw);
    expect(result.teachingAnimations).toEqual([]);
    expect(result.issues.some((issue) => issue.id.endsWith(':field-visualIdea'))).toBe(true);
    expect(result.actions).toEqual([{ id: 'saved', type: 'speech', text }]);
    expect(raw).toEqual(original);
  });

  it('does not derive an absent idea from an incomplete design containing only a plausible objective', () => {
    const raw: Record<string, unknown> = { ...animation(), visualDesign: { version: 'visual-evidence-v1', objective: '已有设想，但缺少实际教学对象和事件' } };
    delete raw.visualIdea;
    const result = compile(raw);
    expect(result.teachingAnimations).toEqual([]);
    expect(result.issues.some((issue) => issue.id.endsWith(':field-visualIdea'))).toBe(true);
  });

  it.each(['title', 'question', 'rationale', 'sourceBasis', 'beats', 'scene', 'exit'] as const)(
    'diagnoses the missing %s field while retaining a healthy sibling and the immutable manuscript', (field) => {
      const healthy = animation(); const raw: Record<string, unknown> = { ...animation() }; delete raw[field];
      const original = structuredClone(raw);
      const result = compileManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: 'teaching-animation-v4',
        output: { pageId: outline.id, cues: [], teachingAnimations: [healthy, raw] } });
      expect(result.teachingAnimations).toHaveLength(1);
      expect(result.teachingAnimations?.[0]).toEqual(compile(healthy).teachingAnimations?.[0]);
      expect(result.issues.some((issue) => issue.id.endsWith(`:field-${field}`))).toBe(true);
      expect(result.issues.some((issue) => issue.id.endsWith(':invalid'))).toBe(false);
      expect(result.actions).toEqual([{ id: 'saved', type: 'speech', text }]);
      expect(raw).toEqual(original);
    });

  it.each(['explicit-conflict', 'legacy-state', 'legacy-keyframe'] as const)('does not infer a v4 authored strategy over %s', (failure) => {
    const resource = animation(); delete resource.actionPolicy;
    if (failure === 'legacy-state') resource.beats[0].states![0].emphasis = true;
    if (failure === 'legacy-keyframe') resource.beats[0].keyframes = [{ at: 0, poses: [], states: [{ nodeId: 'evidence', draw: 0.5 }] }];
    const raw = failure === 'explicit-conflict' ? { ...resource, actionPolicy: 'different-policy' } : resource;
    const result = compileManuscriptVisualActions({ outline, content, narration,
      teachingAnimationPolicy: 'teaching-animation-v4', output: { pageId: outline.id, cues: [], teachingAnimations: [raw] } });
    expect(result.teachingAnimations).toEqual([]);
    expect(result.issues.length).toBeGreaterThan(0);
    expect(result.actions).toEqual([{ id: 'saved', type: 'speech', text }]);
  });

  it('adopts a bounded binding repair that clarifies internal design explanations without changing displayed facts', async () => {
    const resource = animation(); resource.visualDesign!.subjects[0].nodeIds = ['missing-evidence'];
    const repaired = structuredClone(resource);
    repaired.visualDesign!.subjects[0].nodeIds = ['evidence'];
    repaired.visualDesign!.objective = '在共同依据上看清比较结论';
    repaired.visualDesign!.moments[0].observe = '先观察已经显示的共同依据';
    repaired.visualDesign!.moments[0].infer = '这构成后续比较的共同前提';
    expect(preservesTeachingAnimationFacts(resource, repaired)).toBe(true);
    const aiCall = vi.fn().mockResolvedValueOnce(JSON.stringify(output(resource)))
      .mockResolvedValueOnce(JSON.stringify({ pageId: outline.id, repairs: [{ index: 0, resource: repaired }] }));
    const result = await generateManuscriptVisualActions({ outline, content, narration,
      teachingAnimationPolicy: 'teaching-animation-v4', teachingSourceContext: source, aiCall });
    expect(aiCall).toHaveBeenCalledTimes(2);
    expect(result.issues).toEqual([]);
    expect(result.teachingAnimations?.[0].visualDesign).toEqual(repaired.visualDesign);
    expect(result.teachingAnimations?.[0].scene).toEqual(compile(resource).teachingAnimations?.[0].scene);
    expect(result.actions).toEqual([{ id: 'saved', type: 'speech', text }]);
  });

  it('allows extra real node bindings and rewritten PPT explanations while preserving existing commitments', () => {
    const resource = animation();
    resource.visualDesign!.pptComplements = [{ speechId: 'earlier', elementIds: ['ppt-evidence'], reason: '原PPT已呈现依据' }];
    const repaired = structuredClone(resource);
    repaired.visualDesign!.subjects[0].nodeIds.push('result');
    repaired.visualDesign!.pptComplements[0].reason = '先在原PPT建立共同依据，再进入比较';
    expect(preservesTeachingAnimationFacts(resource, repaired)).toBe(true);
  });

  it('accepts exact text ownership repair without deleting, duplicating or changing pre-existing facts', async () => {
    const resource = animation();
    resource.scene!.html = resource.scene!.html.replace('<section class="scene">', '<section class="scene"><header>建立比较依据</header>');
    const repaired = structuredClone(resource);
    repaired.scene!.html = repaired.scene!.html.replace('<header>', '<header data-node="caption">');
    repaired.beats.forEach((beat) => beat.states!.push({ nodeId: 'caption' }));
    repaired.visualDesign!.subjects[0].nodeIds.push('caption');
    expect(preservesTeachingAnimationFacts(resource, repaired)).toBe(true);
    const aiCall = vi.fn().mockResolvedValueOnce(JSON.stringify(output(resource)))
      .mockResolvedValueOnce(JSON.stringify({ pageId: outline.id, repairs: [{ index: 0, resource: repaired }] }));
    const result = await generateManuscriptVisualActions({ outline, content, narration,
      teachingAnimationPolicy: 'teaching-animation-v4', teachingSourceContext: source, aiCall });
    expect(aiCall).toHaveBeenCalledTimes(2);
    expect(result.issues).toEqual([]);
    expect(result.teachingAnimations?.[0].scene?.html).toContain('data-node="caption"');
    expect(result.actions).toEqual([{ id: 'saved', type: 'speech', text }]);
    expect(resource.scene!.html).toContain('<header>建立比较依据</header>');

    for (const failure of ['delete', 'duplicate', 'rewrite', 'shrink', 'remove-subject', 'change-state'] as const) {
      const invalid = structuredClone(repaired);
      if (failure === 'delete') { invalid.scene!.html = invalid.scene!.html.replace('<header data-node="caption">建立比较依据</header>', ''); invalid.beats.forEach((beat) => { beat.states = beat.states!.filter((state) => state.nodeId !== 'caption'); }); }
      if (failure === 'duplicate') { invalid.scene!.html += '<p data-node="duplicate">建立比较依据</p>'; invalid.beats[0].states!.push({ nodeId: 'duplicate' }); }
      if (failure === 'rewrite') invalid.scene!.html = invalid.scene!.html.replace('建立比较依据</header>', '换成不同的结论</header>');
      if (failure === 'shrink') invalid.scene!.css = invalid.scene!.css.replace('font-size:32px', 'font-size:24px');
      if (failure === 'remove-subject') invalid.visualDesign!.subjects.shift();
      if (failure === 'change-state') invalid.beats[0].states = invalid.beats[0].states!.filter((state) => state.nodeId !== 'evidence');
      expect(preservesTeachingAnimationFacts(resource, invalid), failure).toBe(false);
    }
  });

  it('matches repeated originally unowned labels by multiplicity and still requires controlled candidate text', () => {
    const resource = animation(); resource.scene!.html += '<p>依据</p><p>依据</p>';
    const repaired = structuredClone(resource);
    repaired.scene!.html = repaired.scene!.html.replace('<p>依据</p><p>依据</p>', '<p data-node="captionA">依据</p><p data-node="captionB">依据</p>');
    repaired.beats.forEach((beat) => beat.states!.push({ nodeId: 'captionA' }, { nodeId: 'captionB' }));
    expect(preservesTeachingAnimationFacts(resource, repaired)).toBe(true);
    const omitted = structuredClone(repaired); omitted.scene!.html = omitted.scene!.html.replace('<p data-node="captionB">依据</p>', '');
    expect(preservesTeachingAnimationFacts(resource, omitted)).toBe(false);
    const stillUnowned = structuredClone(repaired); stillUnowned.scene!.html = stillUnowned.scene!.html.replace(' data-node="captionB"', '');
    expect(preservesTeachingAnimationFacts(resource, stillUnowned)).toBe(false);
  });

  it.each(['subject', 'kind', 'source', 'real-binding', 'new-invalid-binding', 'moment', 'moment-subject', 'ppt-binding', 'visible-fact', 'state', 'action'] as const)(
    'rejects a design repair that changes or removes %s', (failure) => {
      const resource = animation();
      resource.visualDesign!.pptComplements = [{ speechId: 'earlier', elementIds: ['ppt-evidence'], reason: '原PPT已呈现依据' }];
      resource.beats[0].actions = [{ nodeId: 'evidence', effect: 'highlight', reason: '关注共同依据', at: 0, durationMs: 300 }];
      const changed = structuredClone(resource);
      if (failure === 'subject') changed.visualDesign!.subjects.shift();
      if (failure === 'kind') changed.visualDesign!.subjects[0].kind = 'data';
      if (failure === 'source') changed.visualDesign!.subjects[0].sourceQuote = '不同的依据';
      if (failure === 'real-binding') changed.visualDesign!.subjects[0].nodeIds = ['result'];
      if (failure === 'new-invalid-binding') changed.visualDesign!.subjects[0].nodeIds.push('missing-node');
      if (failure === 'moment') changed.visualDesign!.moments.shift();
      if (failure === 'moment-subject') changed.visualDesign!.moments[1].subjectIds = ['conclusion'];
      if (failure === 'ppt-binding') changed.visualDesign!.pptComplements[0].elementIds = ['different-ppt'];
      if (failure === 'visible-fact') changed.scene!.html = changed.scene!.html.replace('已经观察到的依据', '改写成另一项事实');
      if (failure === 'state') changed.beats[0].states = [];
      if (failure === 'action') changed.beats[0].actions = [];
      expect(preservesTeachingAnimationFacts(resource, changed)).toBe(false);
    });

  it('keeps the final conclusion visible until a shared exact ending phrase finishes', () => {
    const resource = animation();
    resource.beats[1].endSpeechAnchor = { quote: '差异', occurrence: 0 };
    resource.exit = at('比较差异。');
    const result = compile(resource);
    expect(result.issues).toEqual([]);
    expect(result.teachingAnimations?.[0].exit).toEqual(resource.exit);
    expect(result.teachingAnimations?.[0].beats[1].endSpeechAnchor).toEqual(resource.beats[1].endSpeechAnchor);
    const cue = { type: 'spotlight', target: { elementId: 'ppt-evidence' }, ...at('差异') };
    const withCue = compileManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: 'teaching-animation-v4',
      output: { ...output(resource), cues: [cue] } });
    expect(withCue.actions.some((action) => action.type === 'spotlight')).toBe(true);
    const legacy = structuredClone(resource); delete legacy.visualDesign;
    expect(compile(legacy, 'teaching-animation-v3').issues.some((issue) => issue.message.includes('结束短语无效'))).toBe(true);
  });

  it('does not repair a missing illustration by weakening its commitment to text', async () => {
    const resource = animation(); resource.visualDesign!.subjects[0].kind = 'illustration';
    const weakened = structuredClone(resource); weakened.visualDesign!.subjects[0].kind = 'text';
    expect(preservesTeachingAnimationFacts(resource, weakened)).toBe(false);
    const aiCall = vi.fn().mockResolvedValueOnce(JSON.stringify(output(resource)))
      .mockResolvedValueOnce(JSON.stringify({ pageId: outline.id, repairs: [{ index: 0, resource: weakened }] }));
    const result = await generateManuscriptVisualActions({ outline, content, narration,
      teachingAnimationPolicy: 'teaching-animation-v4', teachingSourceContext: source, aiCall });
    expect(aiCall).toHaveBeenCalledTimes(2);
    expect(result.issues.some((issue) => issue.message.includes('没有实际图形笔画'))).toBe(true);
    expect(result.teachingAnimations?.[0].visualDesign).toEqual(resource.visualDesign);
    expect(result.actions).toEqual([{ id: 'saved', type: 'speech', text }]);
  });

  it('requires the declared subject itself to map to genuine geometry, rather than an unrelated decorative shape', () => {
    const resource = animation(); resource.visualDesign!.subjects[0].kind = 'illustration';
    resource.scene!.html = resource.scene!.html.replace('<p data-node="evidence">已经观察到的依据</p>',
      '<svg data-node="evidence" viewBox="0 0 200 140"><path d="M10 120Q45 15 180 30L155 120Z" fill="#e3f2e8" stroke="#16766d" stroke-width="3"/></svg>');
    expect(compile(resource).issues).toEqual([]);
    const missing = structuredClone(resource); missing.visualDesign!.subjects[0].nodeIds = ['does-not-exist'];
    expect(compile(missing).issues.some((issue) => issue.message.includes('不存在的画面节点'))).toBe(true);
    expect(compile(missing).teachingAnimations).toHaveLength(1);
  });

  it('checks each subject against adopted sources independently of resource-level source quotations', async () => {
    const resource = animation(); resource.visualDesign!.subjects[0].sourceQuote = '来源未建立的额外事实';
    const aiCall = vi.fn().mockResolvedValueOnce(JSON.stringify(output(resource)))
      .mockResolvedValueOnce(JSON.stringify({ pageId: outline.id, repairs: [] }));
    const result = await generateManuscriptVisualActions({ outline, content, narration,
      teachingAnimationPolicy: 'teaching-animation-v4', teachingSourceContext: source, aiCall });
    expect(aiCall).toHaveBeenCalledTimes(2);
    expect(result.issues.some((issue) => issue.message.includes('视觉对象') && issue.message.includes('依据未出现在'))).toBe(true);
    expect(result.teachingAnimations).toHaveLength(1);
  });

  it('accounts for original speech outside the scene through actual PPT evidence without rewriting speech', () => {
    const extended = { ...narration, segments: [{ id: 'earlier', pageId: outline.id, text: '先说明已有的依据。', semanticIds: [] }, ...narration.segments] };
    const resource = animation();
    expect(compile(resource, 'teaching-animation-v4', extended).issues.some((issue) => issue.message.includes('未由视觉事件'))).toBe(true);
    resource.visualDesign!.pptComplements.push({ speechId: 'earlier', elementIds: ['fake-ppt'], reason: '原PPT已经呈现所需依据' });
    expect(compile(resource, 'teaching-animation-v4', extended).issues.some((issue) => issue.message.includes('未指向本页实际元素'))).toBe(true);
    resource.visualDesign!.pptComplements[0].elementIds = ['ppt-evidence'];
    const result = compile(resource, 'teaching-animation-v4', extended);
    expect(result.issues).toEqual([]);
    expect(result.actions.filter((action) => action.type === 'speech').map(({ text }) => text)).toEqual(extended.segments.map(({ text }) => text));
  });

  it('requires visual coverage for spoken content while retaining silent transition identities and exact saved speech', () => {
    const silent = { ...narration, segments: [
      { id: 'empty-transition', pageId: outline.id, text: '', semanticIds: [] },
      ...narration.segments,
      { id: 'whitespace-transition', pageId: outline.id, text: ' \n\t ', semanticIds: [] },
    ] };
    const before = structuredClone(silent);
    const resource = animation();
    const result = compile(resource, 'teaching-animation-v4', silent);
    expect(result.issues).toEqual([]);
    expect(silent).toEqual(before);
    expect(result.actions.filter((action) => action.type === 'speech').map(({ id, text }) => ({ id, text })))
      .toEqual(silent.segments.map(({ id, text }) => ({ id, text })));
    expect(result.teachingAnimations?.[0].beats).toEqual(compile(resource).teachingAnimations?.[0].beats);
    const spoken = { ...silent, segments: [...silent.segments, { id: 'required-condition', pageId: outline.id, text: '还必须保留这个条件。', semanticIds: [] }] };
    expect(compile(resource, 'teaching-animation-v4', spoken).issues.some((issue) => issue.message.includes('required-condition') && issue.message.includes('未由视觉事件'))).toBe(true);
    expect(auditTeachingAnimationPageCoverage([resource], [{ id: 'unknown-text' }], new Set()).some((issue) => issue.message.includes('unknown-text'))).toBe(true);
  });

  it('recognizes solid illustrations and code lines inside uncontrolled code wrappers', () => {
    const resource = animation();
    resource.visualDesign!.subjects[0].kind = 'illustration';
    resource.scene!.html = '<section class="scene"><svg data-node="evidence" viewBox="0 0 100 100"><circle cx="50" cy="50" r="40" fill="#16766d"/></svg><p data-node="result">比较结论</p></section>';
    expect(auditTeachingAnimationVisualDesign(resource)).toEqual([]);
    resource.visualDesign!.subjects[0].kind = 'code';
    resource.scene!.html = '<section class="scene"><pre><code><span data-node="evidence">value = value + 1</span></code></pre><p data-node="result">比较结论</p></section>';
    expect(auditTeachingAnimationVisualDesign(resource)).toEqual([]);
  });

  it('does not count a hidden ancestor or an empty visible parent as observed evidence', () => {
    const resource = animation();
    resource.scene!.html = '<section class="scene" data-node="parent"><p data-node="evidence">实际依据</p><p data-node="result">比较结论</p></section>';
    expect(auditTeachingAnimationVisualDesign(resource).some((issue) => issue.includes('未展示'))).toBe(true);
    resource.beats.forEach((beat) => beat.states!.push({ nodeId: 'parent' }));
    expect(auditTeachingAnimationVisualDesign(resource)).toEqual([]);
    resource.visualDesign!.subjects[0].nodeIds = ['parent'];
    resource.beats[0].states = [{ nodeId: 'parent' }];
    expect(auditTeachingAnimationVisualDesign(resource).some((issue) => issue.includes('未展示'))).toBe(true);
  });

  it('does not credit PPT evidence while the teaching scene actually covers the page', () => {
    const resource = animation();
    resource.beats[0].speechId = 'intro'; resource.beats[1].speechId = 'ending'; resource.exit.speechId = 'ending';
    resource.visualDesign!.pptComplements = [{ speechId: 'middle', elementIds: ['ppt-evidence'], reason: '已有证据' }];
    const issues = auditTeachingAnimationPageCoverage([resource], [{ id: 'intro' }, { id: 'middle' }, { id: 'ending' }], new Set(['ppt-evidence']));
    expect(issues.some((issue) => issue.message.includes('无法看见PPT证据'))).toBe(true);
    expect(issues.some((issue) => issue.message.includes('未由视觉事件'))).toBe(true);
  });
});


it('pins v5 shared capabilities while retaining the v4 source-grounded design contract', async () => {
  const aiCall = vi.fn().mockResolvedValue(JSON.stringify(output(animation())));
  const result = await generateManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: 'teaching-animation-v5',
    teachingSourceContext: source, aiCall });
  expect(aiCall).toHaveBeenCalledOnce();
  expect(aiCall.mock.calls[0][0]).toContain('RESILIENT_TEACHING_ANIMATION_V5');
  expect(aiCall.mock.calls[0][0]).toContain('fill-opacity, stroke-opacity');
  expect(aiCall.mock.calls[0][0]).toContain('aria-label');
  expect(aiCall.mock.calls[0][0]).toContain('TEACHING_ANIMATION_CONTAINER_GEOMETRY_V1');
  expect(aiCall.mock.calls[0][0]).toContain('1162x714 -> 1114x666');
  expect(aiCall.mock.calls[0][0]).toContain('992x553 -> 944x505');
  expect(aiCall.mock.calls[0][0]).toContain('906x516 -> 858x468');
  expect(aiCall.mock.calls[0][0]).toContain('24px padding on EACH side');
  expect(aiCall.mock.calls[0][0]).toContain('automatic grid minimum sizes');
  expect(aiCall.mock.calls[0][0]).toContain('body text at least 24px');
  const constraints = JSON.parse(aiCall.mock.calls[0][1]).renderingConstraints;
  expect(constraints.hostPaddingPx).toBe(TEACHING_ANIMATION_HOST_PADDING_PX);
  expect(constraints.referenceStageSizesIncludingHostPadding).toEqual(TEACHING_ANIMATION_REFERENCE_STAGE_SIZES);
  expect(constraints.referenceContentSizesExcludingHostPadding).toEqual(TEACHING_ANIMATION_REFERENCE_CONTENT_SIZES);
  expect(constraints.referenceContentSizesExcludingHostPadding).toEqual([
    { width: 1114, height: 666 }, { width: 944, height: 505 }, { width: 858, height: 468 },
  ]);
  expect(result.issues).toEqual([]);
  expect(restoreTeachingAnimationResources(result.teachingAnimations, result.actions, 'teaching-animation-v5')).toEqual(result.teachingAnimations);
});

it.each([
  ['teaching-animation-v1', TEACHING_ANIMATION_AUTHORING_RULES],
  ['teaching-animation-v2', TEACHING_HTML_ANIMATION_AUTHORING_RULES],
  ['teaching-animation-v3', TEACHING_AUTHORED_ANIMATION_AUTHORING_RULES],
  ['teaching-animation-v4', TEACHING_DESIGNED_ANIMATION_AUTHORING_RULES],
] as const)('leaves the complete %s author prompt and existing geometry request unchanged', async (policy, rules) => {
  const aiCall = vi.fn().mockResolvedValue(JSON.stringify({ pageId: outline.id, cues: [], teachingAnimations: [] }));
  await generateManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: policy,
    teachingSourceContext: source, aiCall });
  expect(aiCall).toHaveBeenCalledOnce();
  expect(beforeSharedProcessGuidance(aiCall.mock.calls[0][0])).toBe(rules.join('\n\n'));
  expect(aiCall.mock.calls[0][0]).not.toContain('TEACHING_ANIMATION_CONTAINER_GEOMETRY_V1');
  const request = JSON.parse(aiCall.mock.calls[0][1]);
  expect(request.renderingConstraints).toEqual(policy === 'teaching-animation-v1' ? undefined : {
    widthQueries: 'container', minimumBodyFontPx: 24, hostPaddingPx: 24,
    referenceStageSizesIncludingHostPadding: [
      { width: 1162, height: 714 }, { width: 992, height: 553 }, { width: 906, height: 516 },
    ],
  });
});

it('uses resource-owned browser findings for a content-preserving local repair', async () => {
  const resource = animation(), repaired = structuredClone(resource);
  repaired.scene!.css = repaired.scene!.css.replace('gap:24px', 'gap:16px');
  const auditAnimation = vi.fn(async (candidate: TeachingAnimationResource) => ({ resourceId: candidate.id, status: 'checked' as const,
    method: 'teaching-animation-player-chromium-v1' as const, framesChecked: 150,
    issues: candidate.scene!.css.includes('gap:24px') ? ['实际文字超出显示区域'] : [] }));
  const aiCall = vi.fn().mockResolvedValueOnce(JSON.stringify(output(resource)))
    .mockResolvedValueOnce(JSON.stringify({ pageId: outline.id, repairs: [{ index: 0, resource: repaired }] }));
  const result = await generateManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: 'teaching-animation-v5',
    teachingSourceContext: source, aiCall, auditAnimation });
  expect(aiCall).toHaveBeenCalledTimes(2); expect(auditAnimation).toHaveBeenCalledTimes(2);
  expect(JSON.parse(aiCall.mock.calls[1][1]).repairTargets[0].diagnostics.join()).toContain('实际文字超出显示区域');
  expect(result.teachingAnimationGeneration?.repairStatus).toBe('adopted');
  expect(result.teachingAnimationAudits?.[0]).toMatchObject({ status: 'checked', issues: [] });
  expect(result.issues).toEqual([]);
});

it('keeps unavailable browser evidence explicit and does not ask the model to fix the audit service', async () => {
  const aiCall = vi.fn().mockResolvedValue(JSON.stringify(output(animation())));
  const result = await generateManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: 'teaching-animation-v5',
    teachingSourceContext: source, aiCall, auditAnimation: async (resource) => ({ resourceId: resource.id, status: 'unavailable',
      method: 'teaching-animation-player-chromium-v1', issues: [], framesChecked: 0, reason: 'Chromium unavailable' }) });
  expect(aiCall).toHaveBeenCalledOnce();
  expect(result.teachingAnimationAudits?.[0].status).toBe('unavailable');
  expect(result.issues.some((issue) => issue.message.includes('检查尚未完成'))).toBe(true);
  expect(result.teachingAnimations).toHaveLength(1);
});

it('retains an older player capability gap without buying an ineffective authoring repair', async () => {
  const aiCall = vi.fn().mockResolvedValue(JSON.stringify(output(animation())));
  const result = await generateManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: 'teaching-animation-v5',
    teachingSourceContext: source, aiCall, auditAnimation: async (resource) => ({ resourceId: resource.id, status: 'checked',
      method: 'teaching-animation-player-chromium-v2', issues: ['SVG 检查能力不可用'], diagnosticOnlyIssueIndexes: [0], framesChecked: 100,
      svgPaint: { status: 'unavailable', framesChecked: 100, unavailableFrames: 100, primitives: [] } }) });
  expect(aiCall).toHaveBeenCalledOnce();
  expect(result.issues.some((issue) => issue.message.includes('SVG 检查能力不可用'))).toBe(true);
  expect(result.teachingAnimationAudits?.[0].svgPaint?.status).toBe('unavailable');
  expect(result.teachingAnimations).toHaveLength(1);
});

it('still repairs real overflow while excluding capability-only diagnostics from paid repair context', async () => {
  const resource = animation(), repaired = structuredClone(resource);
  repaired.scene!.css = repaired.scene!.css.replace('gap:24px', 'gap:16px');
  const aiCall = vi.fn().mockResolvedValueOnce(JSON.stringify(output(resource)))
    .mockResolvedValueOnce(JSON.stringify({ pageId: outline.id, repairs: [{ index: 0, resource: repaired }] }));
  const result = await generateManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: 'teaching-animation-v5',
    teachingSourceContext: source, aiCall, auditAnimation: async (candidate) => ({ resourceId: candidate.id, status: 'checked',
      method: 'teaching-animation-player-chromium-v2', framesChecked: 100,
      issues: candidate.scene!.css.includes('gap:24px') ? ['能力尚不可用', '实际文字越界'] : ['能力尚不可用'],
      diagnosticOnlyIssueIndexes: [0] }) });
  expect(aiCall).toHaveBeenCalledTimes(2);
  const diagnostics = JSON.parse(aiCall.mock.calls[1][1]).repairTargets[0].diagnostics;
  expect(diagnostics.join()).toContain('实际文字越界');
  expect(diagnostics.join()).not.toContain('能力尚不可用');
  expect(result.issues.some((issue) => issue.message.includes('能力尚不可用'))).toBe(true);
});


describe('single-pass animation v6', () => {
  const checked = async (resource: TeachingAnimationResource) => ({ resourceId: resource.id, status: 'checked' as const,
    method: 'teaching-animation-player-chromium-v2' as const, framesChecked: 150, issues: [] });

  it('requires an explicit quality gate when selecting the policy for new requests', () => {
    expect(CURRENT_TEACHING_ANIMATION_POLICY).toBe('teaching-animation-v5');
    expect(teachingAnimationPolicyForNewRequest()).toBe('teaching-animation-v5');
    expect(teachingAnimationPolicyForNewRequest(false)).toBe('teaching-animation-v5');
    expect(teachingAnimationPolicyForNewRequest(true)).toBe('teaching-animation-v6');
    expect(isTeachingAnimationPolicy('teaching-animation-v6')).toBe(true);
    expect(teachingAnimationNarrationGuidance('teaching-animation-v6')).toBe(teachingAnimationNarrationGuidance('teaching-animation-v5'));
  });

  it('saves the exact full response before parsing and checks a compiled draft only once without model repair', async () => {
    const response = JSON.stringify(output(animation()));
    const events: string[] = [];
    const aiCall = vi.fn(async (_system: string, _request: string) => { events.push('author'); return response; });
    const repairAiCall = vi.fn();
    const auditAnimation = vi.fn(async (resource: TeachingAnimationResource) => {
      events.push('audit'); return { ...await checked(resource), issues: ['真实文字遮挡，需教师核对'] };
    });
    const result = await generateManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: 'teaching-animation-v6',
      teachingSourceContext: source, aiCall, repairAiCall, auditAnimation,
      onAuthoringResponse: async (raw) => { expect(raw).toBe(response); events.push('response-saved'); },
      onFirstDraft: async (draft) => { expect(draft.teachingAnimations).toHaveLength(1); events.push('draft-saved'); } });
    expect(events).toEqual(['author', 'response-saved', 'draft-saved', 'audit']);
    expect(aiCall).toHaveBeenCalledOnce(); expect(repairAiCall).not.toHaveBeenCalled(); expect(auditAnimation).toHaveBeenCalledOnce();
    expect(result.teachingAnimations).toHaveLength(1);
    expect(result.teachingAnimationGeneration).toMatchObject({ authoringPolicy: 'teaching-animation-v6', automaticRepair: false,
      stage: 'complete', repairStatus: 'retained' });
    expect(result.issues.some((issue) => issue.message.includes('真实文字遮挡'))).toBe(true);
    expect(beforeSharedProcessGuidance(aiCall.mock.calls[0][0])).toBe(TEACHING_SINGLE_PASS_ANIMATION_AUTHORING_RULES.join('\n\n'));
    expect(restoreTeachingAnimationResources(result.teachingAnimations, result.actions, 'teaching-animation-v6')).toEqual(result.teachingAnimations);
  });

  it.each(['success', 'reference-failure'])('records only local compile work, including %s', async outcome => {
    const snapshots: GenerationPerformanceSnapshot[] = [];
    const raw = outcome === 'success' ? output(animation()) : { ...output(animation()), teachingAnimations: [
      { ...animation(), sourceBasis: undefined, sourceBasisRefs: ['missing-source'] },
    ] };
    const aiCall = vi.fn().mockResolvedValue(JSON.stringify(raw));
    const run = runWithGenerationPerformance(() => generateManuscriptVisualActions({ outline, content, narration,
      teachingAnimationPolicy: 'teaching-animation-v6', teachingSourceContext: source, aiCall, auditAnimation: checked }), {
      executionId: `compile-${outcome}`, queuedAt: Date.now(), onSnapshot: async snapshot => { snapshots.push(snapshot); },
    });
    if (outcome === 'success') await run; else await expect(run).rejects.toThrow();
    expect(snapshots.at(-1)?.phases.compile?.count).toBe(1);
    expect(snapshots.at(-1)?.phases.model).toBeUndefined();
    expect(snapshots.at(-1)?.phases.browser).toBeUndefined();
    expect(snapshots.at(-1)?.settled).toBe(true);
  });

  it('diagnoses missing scene node identities without removing facts or guessing a similarly named CSS class', () => {
    const resource = animation();
    resource.scene!.html = resource.scene!.html.replace('class="scene"', 'class="scene omitted-node"');
    resource.beats[1].states!.push({ nodeId: 'omitted-node' });
    const before = structuredClone(resource);
    const result = compileManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: 'teaching-animation-v6', output: output(resource) });
    expect(result.teachingAnimations).toEqual([]);
    expect(result.issues.some(issue => issue.message.includes('omitted-node') && issue.message.includes('data-node'))).toBe(true);
    expect(resource).toEqual(before);
  });

  it('keeps descendant TeX order, multiplicity and existing owner in every bounded repair', () => {
    const original = animation();
    original.scene!.html = original.scene!.html.replace('已经观察到的依据',
      '已经观察到的依据<span data-math="x=4"></span><span data-math="y=5"></span><span data-math="x=4"></span>');
    expect(preservesTeachingAnimationFacts(original, structuredClone(original))).toBe(true);
    for (const failure of ['changed', 'deleted', 'duplicated', 'reordered', 'moved-owner']) {
      const next = structuredClone(original);
      if (failure === 'changed') next.scene!.html = next.scene!.html.replace('data-math="x=4"', 'data-math="x=9"');
      if (failure === 'deleted') next.scene!.html = next.scene!.html.replace('<span data-math="x=4"></span>', '');
      if (failure === 'duplicated') next.scene!.html = next.scene!.html.replace('data-math="y=5"', 'data-math="x=4"');
      if (failure === 'reordered') next.scene!.html = next.scene!.html.replace('x=4', 'temporary').replace('y=5', 'x=4').replace('temporary', 'y=5');
      if (failure === 'moved-owner') next.scene!.html = next.scene!.html.replace('<span data-math="y=5"></span>', '')
        .replace('对应的比较结论', '对应的比较结论<span data-math="y=5"></span>');
      expect(preservesTeachingAnimationFacts(original, next), failure).toBe(false);
    }
  });

  it('diagnoses hidden controlled ancestors without inserting a show, dropping a draw or changing the original timing', () => {
    const original = animation();
    original.scene!.html = original.scene!.html.replace('<section class="scene">', '<section class="scene" data-node="phase">');
    original.beats[0].actions = [{ nodeId: 'evidence', effect: 'highlight', reason: '强调原有条件', at: 0, durationMs: 300 }];
    const before = structuredClone(original);
    const result = compileManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: 'teaching-animation-v6', output: output(original) });
    expect(result.teachingAnimations).toEqual([]);
    expect(result.issues.some(issue => issue.message.includes('evidence') && issue.message.includes('phase') && issue.message.includes('受控祖先'))).toBe(true);
    expect(original).toEqual(before);
  });

  it('recognizes actual descendant formulas while retaining source, node IDs, states and all authored timing', () => {
    const original = animation();
    original.scene!.html = original.scene!.html.replace('已经观察到的依据', '<span data-math="x=4"></span>');
    original.visualDesign!.subjects[0].kind = 'formula';
    const before = structuredClone(original);
    const result = compileManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: 'teaching-animation-v6', output: output(original) });
    expect(result.issues).toEqual([]); expect(result.teachingAnimations).toHaveLength(1);
    expect(result.teachingAnimations![0].beats).toEqual(original.beats);
    expect(result.teachingAnimations![0].scene!.html.match(/data-node=/g)).toHaveLength(2);
    expect(result.teachingAnimations![0].visualDesign).toEqual(original.visualDesign);
    expect(original).toEqual(before);
  });

  it('retains malformed author output durably and never purchases another response', async () => {
    const raw = '{"pageId":"comparison","teachingAnimations":';
    const onAuthoringResponse = vi.fn(async () => undefined), repairAiCall = vi.fn();
    const aiCall = vi.fn().mockResolvedValue(raw), auditAnimation = vi.fn();
    await expect(generateManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: 'teaching-animation-v6',
      teachingSourceContext: source, aiCall, repairAiCall, auditAnimation, onAuthoringResponse })).rejects.toThrow();
    expect(onAuthoringResponse).toHaveBeenCalledWith(raw); expect(aiCall).toHaveBeenCalledOnce();
    expect(repairAiCall).not.toHaveBeenCalled(); expect(auditAnimation).not.toHaveBeenCalled();
  });

  it('makes missing browser inspection explicit even when structural checks pass', async () => {
    const aiCall = vi.fn().mockResolvedValue(JSON.stringify(output(animation())));
    const result = await generateManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: 'teaching-animation-v6',
      teachingSourceContext: source, aiCall });
    expect(aiCall).toHaveBeenCalledOnce();
    expect(result.teachingAnimationAudits?.[0]).toMatchObject({ status: 'unavailable', framesChecked: 0 });
    expect(result.issues.some((issue) => issue.message.includes('不能视为质量通过'))).toBe(true);
  });

  it('expands stable source and anchor references into exactly the same executable facts', async () => {
    const aiCall = vi.fn(async (_system: string, requestText: string) => {
      const request = JSON.parse(requestText);
      expect(request.segments).toEqual(narration.segments.map(({ id, text }) => ({ id, text })));
      expect(request.adoptedSourcePassages).toBeUndefined();
      const sourceId = request.sourceCatalog.find((entry: { text: string }) => entry.text === source).id;
      expect(request.sourceEvidence.adoptedOriginalSources).toEqual({ sourceId });
      const reference = (quote: string) => {
        const group = request.anchorCatalog.find((group: { anchors: { quote: string }[] }) => group.anchors.some(anchor => anchor.quote.includes(quote)));
        return { anchorId: group.anchors.find((anchor: { quote: string }) => anchor.quote.includes(quote)).id };
      };
      const resource = animation();
      const compact = { ...resource, sourceBasis: undefined, sourceBasisRefs: [sourceId],
        beats: resource.beats.map((beat) => ({ ...beat, speechId: undefined, speechAnchor: undefined, ...reference(beat.speechAnchor.quote) })),
        exit: reference(resource.exit.speechAnchor.quote), visualDesign: { ...resource.visualDesign!,
          subjects: resource.visualDesign!.subjects.map((subject) => ({ ...subject, sourceQuote: undefined, sourceRef: sourceId })) } };
      return JSON.stringify(output(compact));
    });
    const result = await generateManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: 'teaching-animation-v6',
      teachingSourceContext: source, aiCall, auditAnimation: checked });
    expect(aiCall).toHaveBeenCalledOnce(); expect(result.issues).toEqual([]);
    expect(result.teachingAnimations?.[0].sourceBasis).toEqual([source]);
    expect(result.teachingAnimations?.[0].visualDesign?.subjects.every((subject) => subject.sourceQuote === source)).toBe(true);
    expect(result.teachingAnimations?.[0].beats.map((beat) => beat.speechId)).toEqual(['saved', 'saved']);
    expect(result.teachingAnimationGeneration).toMatchObject({ automaticRepair: false, repairStatus: 'not-needed' });
  });

  it('deduplicates original source text without losing its structure, whitespace or stable identity', () => {
    const original = '  已知 x > 0。\n不可省略该前提。  ';
    const catalog = buildTeachingAnimationAuthoringCatalog({ source: original, conditions: [original] }, narration);
    expect(catalog.sourceCatalog).toHaveLength(1); expect(catalog.sourceCatalog[0].text).toBe(original);
    expect(catalog.sourceEvidence).toEqual({ source: { sourceId: catalog.sourceCatalog[0].id }, conditions: [{ sourceId: catalog.sourceCatalog[0].id }] });
    expect(buildTeachingAnimationAuthoringCatalog({ conditions: [original], source: original }, narration).sourceCatalog[0].id).toBe(catalog.sourceCatalog[0].id);
    const result = expandTeachingAnimationAuthoringOutput({ sourceBasisRefs: [{ sourceId: catalog.sourceCatalog[0].id, quote: '不可省略该前提。' }] }, catalog);
    expect(result).toEqual({ sourceBasis: ['不可省略该前提。'] });
  });

  it('shares catalog speech ownership without dropping exact clauses or repeated occurrences', () => {
    const repeated = { ...narration, segments: [{ ...narration.segments[0], id: 'a-long-immutable-speech-identity-for-this-page',
      text: '检查条件。检查条件。满足后读取数据。分别判断当前值。最后更新索引。' }] };
    const catalog = buildTeachingAnimationAuthoringCatalog(source, repeated);
    const compact = compactTeachingAnimationAnchors(catalog);
    expect(compact).toHaveLength(1);
    expect(compact.flatMap(group => group.anchors.map(anchor => ({ id: anchor.id, speechId: group.speechId,
      speechAnchor: { quote: anchor.quote, occurrence: anchor.occurrence ?? 0 } })))).toEqual(catalog.anchorCatalog);
    expect(new TextEncoder().encode(JSON.stringify(compact)).byteLength).toBeLessThan(new TextEncoder().encode(JSON.stringify(catalog.anchorCatalog)).byteLength);
  });

  it('expands explicit state additions into exactly the same executable resource, keeping complete-state authoring compatible', () => {
    const resource = animation();
    const full = compileManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: 'teaching-animation-v6', output: output(resource) });
    const compact = { ...resource, beats: resource.beats.map(({ states: _states, ...beat }, index) => ({ ...beat,
      stateChanges: { show: index === 0 ? ['evidence'] : ['result'], hide: [] } })) };
    const candidate = compileManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: 'teaching-animation-v6', output: output(compact) });
    expect(candidate).toEqual(full);
    const mixed = { ...compact, beats: [resource.beats[0], compact.beats[1]] };
    expect(compileManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: 'teaching-animation-v6', output: output(mixed) })).toEqual(full);
    expect(compact.beats[0]).not.toHaveProperty('states');
  });

  it('uses previous final visibility across explicit hides and leaves same-event keyframes and actions untouched', () => {
    const resource = { ...animation(), beats: [
      { states: [{ nodeId: 'evidence', visible: false }] },
      { stateChanges: { show: ['evidence', 'result'] } },
      { stateChanges: { hide: ['evidence'] }, keyframes: [{ at: 0, states: [{ nodeId: 'evidence' }, { nodeId: 'result' }] }],
        actions: [{ nodeId: 'evidence', effect: 'fade', direction: 'out', reason: 'Only a temporary display object in this state-expansion unit test', at: 0, durationMs: 100 }] },
      { stateChanges: {} },
    ] };
    const before = structuredClone(resource), expanded = expandTeachingAnimationStateChanges(resource);
    expect(expanded.issues).toEqual([]);
    const beats = (expanded.resource as { beats: { states: unknown; keyframes?: unknown; actions?: unknown }[] }).beats;
    expect(beats.map(beat => beat.states)).toEqual([[{ nodeId: 'evidence', visible: false }],
      [{ nodeId: 'evidence' }, { nodeId: 'result' }], [{ nodeId: 'result' }], [{ nodeId: 'result' }]]);
    expect(beats[2].keyframes).toEqual(resource.beats[2].keyframes);
    expect(beats[2].actions).toEqual(resource.beats[2].actions);
    expect(resource).toEqual(before);
  });

  it('rejects unknown, contradictory or ambiguous visibility changes without inventing a node or discarding the original', () => {
    for (const patch of [
      { stateChanges: { show: ['unknown'] } }, { stateChanges: { hide: ['unknown'] } },
      { stateChanges: { show: ['evidence', 'evidence'] } }, { stateChanges: { show: ['evidence'], hide: ['evidence'] } },
      { stateChanges: { show: ['result'], opacity: 0 } }, { stateChanges: null },
      { states: [{ nodeId: 'evidence' }], stateChanges: { show: ['result'] } },
    ]) {
      const resource = { ...animation(), beats: [{ ...animation().beats[0], states: undefined, ...patch }] };
      const before = structuredClone(resource), expanded = expandTeachingAnimationStateChanges(resource);
      expect(expanded.issues.length).toBeGreaterThan(0); expect(expanded.resource).toEqual(before); expect(resource).toEqual(before);
      const compiled = compileManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: 'teaching-animation-v6', output: output(resource) });
      expect(compiled.teachingAnimations).toEqual([]); expect(compiled.issues.some(issue => issue.id.includes(':state-changes-'))).toBe(true);
    }
  });

  it('restores the exact v5 budget reference so source compression cannot lower the output allowance', async () => {
    const aiCall = vi.fn().mockResolvedValue(JSON.stringify({ pageId: outline.id, cues: [], teachingAnimations: [] }));
    await generateManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: 'teaching-animation-v5', teachingSourceContext: source, aiCall });
    await generateManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: 'teaching-animation-v6', teachingSourceContext: source, aiCall });
    const [legacySystem, legacyPrompt] = aiCall.mock.calls[0];
    const [system, prompt] = aiCall.mock.calls[1];
    expect(system).toContain('SINGLE_PASS_FORMULA_OWNERSHIP:');
    expect(system).toContain('inherit the nearest existing controlled ancestor');
    expect(system).toContain('SINGLE_PASS_TYPED_EVIDENCE:');
    expect(system).toContain('kind:code requires actual pre/code content');
    expect(system).toContain('kind:data is for actual values');
    expect(legacySystem).not.toContain('SINGLE_PASS_FORMULA_OWNERSHIP:');
    expect(legacySystem).not.toContain('SINGLE_PASS_TYPED_EVIDENCE:');
    const reference = teachingAnimationFirstPassBudgetReference(system, prompt);
    expect(reference.system).toBe(legacySystem);
    expect(JSON.parse(reference.prompt)).toEqual(JSON.parse(legacyPrompt));
    expect(teachingAnimationFirstPassBudgetReference(legacySystem, legacyPrompt)).toEqual({ system: legacySystem, prompt: legacyPrompt });
  });

  it('keeps repeated-clause occurrences precise and permits short explicit phrases inside a catalog clause', () => {
    const repeated = { ...narration, segments: [{ ...narration.segments[0], text: '检查条件。检查条件。满足后读取数据。' }] };
    const catalog = buildTeachingAnimationAuthoringCatalog(source, repeated);
    expect(catalog.anchorCatalog.map(({ speechAnchor }) => speechAnchor)).toEqual([
      { quote: '检查条件。', occurrence: 0 }, { quote: '检查条件。', occurrence: 1 }, { quote: '满足后读取数据。', occurrence: 0 },
    ]);
    const explicit = at('读取数据');
    expect(expandTeachingAnimationAuthoringOutput(explicit, catalog)).toEqual(explicit);
  });

  it('rejects invented source references, paraphrased evidence and contradictory or cross-segment anchors', () => {
    const catalog = buildTeachingAnimationAuthoringCatalog(source, { ...narration, segments: [...narration.segments,
      { ...narration.segments[0], id: 'other', text: '另一段解释。' }] });
    const id = catalog.sourceCatalog[0].id, anchorId = catalog.anchorCatalog[0].id;
    for (const value of [
      { sourceBasisRefs: ['unknown'] }, { sourceBasisRefs: [{ sourceId: id, quote: '合理但不存在的依据' }] },
      { sourceBasisRefs: [id], sourceBasis: [source] }, { sourceRef: id, sourceQuote: source },
      { anchorId: 'unknown' }, { anchorId, speechId: 'other' },
      { anchorId, speechAnchor: { quote: '别的短语', occurrence: 0 } },
      { anchorId, endAnchorId: catalog.anchorCatalog.at(-1)!.id },
    ]) expect(() => expandTeachingAnimationAuthoringOutput(value, catalog)).toThrow();
  });
});


describe('explicit immutable-manuscript cue contract v3', () => {
  const authoring = IMMUTABLE_CUE_FIRST_PASS_TEACHING_ANIMATION_AUTHORING_VERSION;
  const pageFor = (surface: 'unplanned' | 'ppt' | 'mixed' | 'animation'): SceneOutline => surface === 'unplanned' ? outline
    : { ...outline, teachingBrief: { schemaVersion: 1, teachingPlan: { teachingSurface: surface } } as SceneOutline['teachingBrief'] };
  const requestFor = async (pin: TeachingAnimationAuthoringVersion | undefined,
    policy: 'teaching-animation-v5' | 'teaching-animation-v6' = 'teaching-animation-v6',
    surface: 'unplanned' | 'ppt' | 'mixed' | 'animation' = 'unplanned') => {
    const aiCall = vi.fn().mockResolvedValue(JSON.stringify({ pageId: outline.id, cues: [], teachingAnimations: [] }));
    await generateManuscriptVisualActions({ outline: pageFor(surface), content, narration, teachingAnimationPolicy: policy,
      ...(pin ? { teachingAnimationAuthoringVersion: pin } : {}), teachingSourceContext: source, aiCall });
    expect(aiCall).toHaveBeenCalledOnce();
    const [system, prompt] = aiCall.mock.calls[0] as [string, string];
    return { system, prompt };
  };
  const checked = async (resource: TeachingAnimationResource) => ({ resourceId: resource.id, status: 'checked' as const,
    method: 'teaching-animation-player-chromium-v2' as const, framesChecked: 150, issues: [] });
  const eventResource = () => {
    const full = animation();
    full.beats[1].actions = ['evidence', 'result'].map(nodeId => ({ nodeId, effect: 'highlight' as const,
      reason: '核对真实依据与对应结论', at: 0.4, durationMs: 200 }));
    const catalog = buildTeachingAnimationAuthoringCatalog({ adoptedOriginalSources: source }, narration,
      { partitionSourcePassages: true, preserveSourceStructure: true });
    const sourceId = catalog.sourceCatalog[0].id;
    const { beats, visualDesign: design, sourceBasis: _sourceBasis, ...resource } = full;
    const { moments, ...visualDesign } = design!;
    const wire = { ...resource, sourceBasisRefs: [sourceId], visualDesign: { ...visualDesign,
      subjects: visualDesign.subjects.map(({ sourceQuote: _sourceQuote, ...subject }) => ({ ...subject, sourceRef: sourceId })) },
    events: beats.map(({ states: _states, actions: _actions, ...beat }, index) => {
      const { beatId: _beatId, ...evidence } = moments[index];
      return { ...beat, evidence, stateChanges: { show: index ? ['result'] : ['evidence'] },
        ...(index ? { actions: [{ nodeIds: ['evidence', 'result'], effect: 'highlight',
          reason: '核对真实依据与对应结论', at: 0.4, durationMs: 200 }] } : {}) };
    }) };
    return { full, wire };
  };

  // Captured before the v3 change using this same small request fixture.
  // The later shared process directive is checked separately; keep all saved
  // policy, source, scene and field-order bytes pinned to their original hashes.
  it.each([
    ['unplanned', 'teaching-animation-v5', undefined, '2acb69aad552fe3d40e0f8d62d418cc4a1f5e1ef768dd93a7dd61333fe4dc70e'],
    ['unplanned', 'teaching-animation-v6', undefined, 'a8cb6309fd6a231199ad3ef4e39e087f4c6f019012139c0c746ba8cba927ded1'],
    ['unplanned', 'teaching-animation-v5', 'planned-first-pass-v1', '4969adfd6818c5cc019536acb8dd9dcd5a81be7959b7268d7a59b7774c1ebbb2'],
    ['unplanned', 'teaching-animation-v6', 'planned-first-pass-v1', '87c1711b6e3ca5f2989b5abfb2df06c5969332b311588130696b708893d877dd'],
    ['unplanned', 'teaching-animation-v5', 'planned-first-pass-v2', 'e682737aba315b2303773c45948dd943dae5abd6a36c3f973322082b6af750f9'],
    ['unplanned', 'teaching-animation-v6', 'planned-first-pass-v2', 'e41ce6bc13df5da333324a2e33562d8e2e4ceeb3beb48f0fd8e1b6ef03b13ad6'],
    ['unplanned', 'teaching-animation-v5', 'planned-ppt-routing-v1', '2acb69aad552fe3d40e0f8d62d418cc4a1f5e1ef768dd93a7dd61333fe4dc70e'],
    ['unplanned', 'teaching-animation-v6', 'planned-ppt-routing-v1', 'a8cb6309fd6a231199ad3ef4e39e087f4c6f019012139c0c746ba8cba927ded1'],
    ['ppt', 'teaching-animation-v5', undefined, '05480c0544b35ecd3d45ae981b7040bd37c90ff56fa0dc13bcfb57bf2cc6e9cb'],
    ['ppt', 'teaching-animation-v6', undefined, 'b3eeb50dcc102ad6d01500ed37068386b166e79f862d5054fe7e42af8927e0a6'],
    ['ppt', 'teaching-animation-v5', 'planned-first-pass-v1', 'e3d9b330ea6a60c2856b79f2483fc2a600624e101a2561b208aa4c49ed207e0e'],
    ['ppt', 'teaching-animation-v6', 'planned-first-pass-v1', 'e3d9b330ea6a60c2856b79f2483fc2a600624e101a2561b208aa4c49ed207e0e'],
    ['ppt', 'teaching-animation-v5', 'planned-first-pass-v2', '8ad6d1e3972c328c73dd1bccc61a4eddb766cabcb6615ba4ccdfc016d745cd9e'],
    ['ppt', 'teaching-animation-v6', 'planned-first-pass-v2', '8ad6d1e3972c328c73dd1bccc61a4eddb766cabcb6615ba4ccdfc016d745cd9e'],
    ['ppt', 'teaching-animation-v5', 'planned-ppt-routing-v1', 'e09e67806f077388802879d5054ca5935dd8d534389a83638d37eac02435bfaa'],
    ['ppt', 'teaching-animation-v6', 'planned-ppt-routing-v1', 'e09e67806f077388802879d5054ca5935dd8d534389a83638d37eac02435bfaa'],
    ['animation', 'teaching-animation-v5', undefined, 'bc6c0850973846edefc2a012c3cf4f3b82401a997f00a4adf340bf4be2fee30c'],
    ['animation', 'teaching-animation-v6', undefined, 'b336db2fb78f0ecd6d85163e33cfa540f4d5d160f420097417ae2db06ac28683'],
    ['animation', 'teaching-animation-v5', 'planned-first-pass-v1', 'afa8e26b129f30793e58ab8644f2c86a68dca5c62760e1a1f983d0e801829d80'],
    ['animation', 'teaching-animation-v6', 'planned-first-pass-v1', '07287fd168b57561e2f5ccc3061242bc8b2c61f7396a18363c6618716a57ce5d'],
    ['animation', 'teaching-animation-v5', 'planned-first-pass-v2', '7fe7d253d6cf1fbd24bcc3f828d9324e36fa97490bd640a5975590592e542c1c'],
    ['animation', 'teaching-animation-v6', 'planned-first-pass-v2', '69c55ee106344a4c0cc18ad8178fbe67c166d1315f264f820aec6ec0b132ac05'],
    ['animation', 'teaching-animation-v5', 'planned-ppt-routing-v1', 'bc6c0850973846edefc2a012c3cf4f3b82401a997f00a4adf340bf4be2fee30c'],
    ['animation', 'teaching-animation-v6', 'planned-ppt-routing-v1', 'b336db2fb78f0ecd6d85163e33cfa540f4d5d160f420097417ae2db06ac28683'],
  ] as const)('preserves legacy request bytes for %s / %s / %s', async (surface, policy, pin, digest) => {
    const request = await requestFor(pin, policy, surface);
    const baseline = surface === 'animation' ? request : { ...request, system: beforeSharedProcessGuidance(request.system) };
    expect(createHash('sha256').update(JSON.stringify([baseline])).digest('hex')).toBe(digest);
  });

  it('requires an explicit v3 pin and retains both the quality gate and accepted new-request selector', () => {
    expect(isTeachingAnimationAuthoringVersion(authoring)).toBe(true);
    expect(isStructuredFirstPassTeachingAnimationAuthoringVersion(authoring)).toBe(true);
    expect(isStructuredFirstPassTeachingAnimationAuthoringVersion(PLANNED_FIRST_PASS_TEACHING_ANIMATION_AUTHORING_VERSION)).toBe(false);
    expect(teachingAnimationPolicyForNewRequest()).toBe('teaching-animation-v5');
    expect(teachingAnimationAuthoringVersionForNewRequest(teachingAnimationPolicyForNewRequest()))
      .toBe(PLANNED_PPT_ROUTING_TEACHING_ANIMATION_AUTHORING_VERSION);
    expect(teachingAnimationAuthoringVersionForNewRequest(teachingAnimationPolicyForNewRequest(true)))
      .toBe(STRUCTURED_FIRST_PASS_TEACHING_ANIMATION_AUTHORING_VERSION);
  });

  it.each(['teaching-animation-v5', 'teaching-animation-v6'] as const)(
    'replaces only the mixed-page immutable-cue rules and saved revision for %s', async policy => {
      const before = structuredClone(narration);
      const previous = await requestFor(STRUCTURED_FIRST_PASS_TEACHING_ANIMATION_AUTHORING_VERSION, policy, 'mixed');
      const current = await requestFor(authoring, policy, 'mixed');
      const priorRequest = JSON.parse(previous.prompt), request = JSON.parse(current.prompt);
      expect(current.system).toBe(previous.system);
      expect(request).toEqual({ ...priorRequest, authoringContractRevision: authoring,
        pptGuidance: { ...priorRequest.pptGuidance, rules: [...IMMUTABLE_MANUSCRIPT_VISUAL_CUE_RULES] } });
      expect(request.pptGuidance).toEqual({ ...TEACHING_ANIMATION_PPT_GUIDANCE, rules: [...IMMUTABLE_MANUSCRIPT_VISUAL_CUE_RULES] });
      expect(request.segments).toEqual(narration.segments.map(({ id, text }) => ({ id, text })));
      expect(narration).toEqual(before);
      const rules = request.pptGuidance.rules.join('\n\n');
      expect(rules).not.toMatch(/semanticId|Finish each natural segment|authoring anchors/);
      expect(rules).toContain('Keep every saved speech ID, text, punctuation and order unchanged');
      expect(rules).toContain('one contiguous substring from that exact saved segment text');
      expect(rules).toContain('exact zero-based occurrence within that speechId');
      expect(rules).toContain('cue the same object again if a later explanation returns to it');
      expect(rules).toContain('selector.quote only when that exact word or phrase is itself the teaching target');
      expect(rules).toContain('header at 0'); expect(rules).toContain('selector.cellId for one table cell');
      expect(rules).toContain('repeat the row-specific cues at each correction sentence');
      expect(rules).toContain('at least two distinct exact IDs'); expect(rules).toContain('do not combine targetElementIds with any selector');
      expect(rules).toContain('at least three distinct rendered nodes'); expect(rules).toContain('each later node as a waypoint with its own speechAnchor');
      expect(rules).toContain('Never invent an edge between independent processes');
      expect(rules).toContain('endSpeechAnchor to the exact final spoken phrase'); expect(rules).toContain('omit it to end at the containing sentence');
      expect(rules).toContain('necessity:"essential" only when'); expect(request.pptGuidance.output).toContain('There is no cue quota');
      expect(request.pptGuidance.coverage).toContain('does NOT execute a spotlight or laser');
      expect(request.pptGuidance.coverage).toContain('suppresses them only while the board is actually visible');
    });

  it.each(['teaching-animation-v5', 'teaching-animation-v6'] as const)(
    'compiles v3 source/anchor/event shorthand and grouped actions without changing %s speech or teaching', async teachingAnimationPolicy => {
      const { full, wire } = eventResource();
      const catalog = buildTeachingAnimationAuthoringCatalog({ adoptedOriginalSources: source }, narration,
        { partitionSourcePassages: true, preserveSourceStructure: true });
      full.beats.forEach((beat, index) => { beat.speechAnchor = catalog.anchorCatalog[index].speechAnchor; });
      const anchored = { ...wire, events: wire.events.map((event, index) => {
        const { speechId: _speechId, speechAnchor: _speechAnchor, ...rest } = event;
        return { ...rest, anchorId: catalog.anchorCatalog[index].id };
      }) };
      const aiCall = vi.fn().mockResolvedValue(JSON.stringify(output(anchored))), repairAiCall = vi.fn();
      const expected = compileManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy, output: output(full) });
      const actual = await generateManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy,
        teachingAnimationAuthoringVersion: authoring, teachingSourceContext: source, aiCall, repairAiCall, auditAnimation: checked });
      expect(actual.issues).toEqual([]); expect(actual.teachingAnimations).toEqual(expected.teachingAnimations);
      expect(actual.actions).toEqual(expected.actions);
      expect(actual.actions.filter(action => action.type === 'speech').map(({ id, text }) => ({ id, text })))
        .toEqual(narration.segments.map(({ id, text }) => ({ id, text })));
      expect(actual.teachingAnimationGeneration).toMatchObject({ authoringContractRevision: authoring, repairStatus: 'not-needed' });
      expect(aiCall).toHaveBeenCalledOnce(); expect(repairAiCall).not.toHaveBeenCalled();
    });

  it.each(['unplanned', 'ppt', 'mixed', 'animation'] as const)(
    'preserves complete v5/v1/v2 output allowances on a %s page for either policy', async surface => {
      const legacy = await requestFor(undefined, 'teaching-animation-v5', surface);
      for (const policy of ['teaching-animation-v5', 'teaching-animation-v6'] as const) {
        const v1 = await requestFor(PLANNED_FIRST_PASS_TEACHING_ANIMATION_AUTHORING_VERSION, policy, surface);
        const v2 = await requestFor(STRUCTURED_FIRST_PASS_TEACHING_ANIMATION_AUTHORING_VERSION, policy, surface);
        const actual = await requestFor(authoring, policy, surface);
        const reference = teachingAnimationFirstPassBudgetReference(actual.system, actual.prompt);
        expect(reference.system).toBe(legacy.system);
        expect(JSON.parse(reference.prompt)).toEqual(JSON.parse(legacy.prompt));
        expect(reference.additionalReferences).toEqual([v1, v2]);
        const budget = createCourseOutputBudget({ resource: 'teaching-animation', thinking: { effort: 'high' } });
        const preserved = [actual, reference, ...reference.additionalReferences!].map(({ system, prompt }) => budget(system, prompt));
        for (const original of [actual, legacy, v1, v2]) expect(Math.max(...preserved)).toBeGreaterThanOrEqual(budget(original.system, original.prompt));
        expect(JSON.parse(actual.prompt).pptGuidance === undefined).toBe(surface === 'ppt' || surface === 'animation');
      }
    });

  it.each(['mixed', 'animation'] as const)(
    'retains all original saved-resource data and the exact %s local-repair suffix in every budget reference', async surface => {
      const { full, wire } = eventResource(), repairs: Array<{ system: string; prompt: string }> = [];
      for (const pin of [undefined, PLANNED_FIRST_PASS_TEACHING_ANIMATION_AUTHORING_VERSION,
        STRUCTURED_FIRST_PASS_TEACHING_ANIMATION_AUTHORING_VERSION, authoring]) {
        const aiCall = vi.fn().mockResolvedValue(JSON.stringify(output(isStructuredFirstPassTeachingAnimationAuthoringVersion(pin) ? wire : full)));
        const repairAiCall = vi.fn(async (system: string, prompt: string) => {
          repairs.push({ system, prompt }); return JSON.stringify({ pageId: outline.id, repairs: [] });
        });
        const result = await generateManuscriptVisualActions({ outline: pageFor(surface), content, narration,
          teachingAnimationPolicy: 'teaching-animation-v5', ...(pin ? { teachingAnimationAuthoringVersion: pin } : {}),
          teachingSourceContext: source, aiCall, repairAiCall,
          auditAnimation: async resource => ({ ...await checked(resource), issues: ['依据区存在真实间距诊断'] }) });
        expect(aiCall).toHaveBeenCalledOnce(); expect(repairAiCall).toHaveBeenCalledOnce();
        expect(result.teachingAnimations).toHaveLength(1);
      }
      const actual = repairs[3], reference = teachingAnimationFirstPassBudgetReference(actual.system, actual.prompt);
      const restored = [reference, ...reference.additionalReferences!];
      expect(restored).toHaveLength(3);
      restored.forEach((entry, index) => {
        expect(entry.system).toBe(repairs[index].system);
        expect(entry.system.match(/LOCAL_TEACHING_ANIMATION_REPAIR:/g)).toHaveLength(1);
        expect(JSON.parse(entry.prompt)).toEqual(JSON.parse(repairs[index].prompt));
        expect(JSON.parse(entry.prompt).repairTargets).toHaveLength(1);
      });
      expect(JSON.parse(actual.prompt).authoringContractRevision).toBe(authoring);
    });
});
