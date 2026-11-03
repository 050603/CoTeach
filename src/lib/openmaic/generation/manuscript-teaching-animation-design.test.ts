import { describe, expect, it, vi } from 'vitest';
import type { TeachingAnimationResource } from '../teaching-animation/types';
import type { SceneOutline, GeneratedSlideContent } from '../types/generation';
import type { NarrationModuleOutput } from './action-binding-types';
import { animationManuscriptFingerprint } from '../teaching-animation/resource';
import { compileManuscriptVisualActions, generateManuscriptVisualActions } from './manuscript-visual-actions';
import { preservesTeachingAnimationFacts, restoreTeachingAnimationResources } from './manuscript-teaching-animations';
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

  it('does not guess a repair target from an ambiguous title on a PPT cue diagnostic', async () => {
    const raw = { pageId: outline.id, cues: [{ type: 'spotlight', target: { elementId: 'ppt-evidence' }, ...at('先看依据') }],
      teachingAnimations: successiveResources() };
    const initial = compileManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: 'teaching-animation-v4', output: raw });
    const aiCall = vi.fn().mockResolvedValueOnce(JSON.stringify(raw)).mockResolvedValue(JSON.stringify({ pageId: outline.id, repairs: [] }));
    const result = await generateManuscriptVisualActions({ outline, content, narration,
      teachingAnimationPolicy: 'teaching-animation-v4', teachingSourceContext: source, aiCall });
    expect(aiCall).toHaveBeenCalledOnce();
    expect(result).toEqual(initial);
    expect(result.issues.some((issue) => issue.id.endsWith(':animation-hidden'))).toBe(true);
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
    expect(result).toEqual(initial);
  });

  it('still repairs a uniquely identified title when its diagnostic belongs to a PPT cue', async () => {
    const [resource] = successiveResources(); resource.exit = at('最后返回课件');
    const repaired = structuredClone(resource); repaired.exit = at('再比较差异');
    const raw = { pageId: outline.id, cues: [{ type: 'spotlight', target: { elementId: 'ppt-evidence' }, ...at('再比较差异') }], teachingAnimations: [resource] };
    const aiCall = vi.fn().mockResolvedValueOnce(JSON.stringify(raw))
      .mockResolvedValueOnce(JSON.stringify({ pageId: outline.id, repairs: [{ index: 0, resource: repaired }] }));
    const result = await generateManuscriptVisualActions({ outline, content, narration,
      teachingAnimationPolicy: 'teaching-animation-v4', teachingSourceContext: source, aiCall });
    expect(aiCall).toHaveBeenCalledTimes(2);
    expect(JSON.parse(aiCall.mock.calls[1][1]).repairTargets.map(({ index }: { index: number }) => index)).toEqual([0]);
    expect(result.issues).toEqual([]);
    expect(result.actions.some((action) => action.type === 'spotlight')).toBe(true);
    expect(result.teachingAnimations?.[0].exit).toEqual(repaired.exit);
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
    expect(withCue.actions.some((action) => action.type === 'spotlight')).toBe(false);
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
