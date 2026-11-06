import { describe, expect, it, vi } from 'vitest';
import type { NarrationModuleOutput } from './action-binding-types';
import type { GeneratedSlideContent, SceneOutline } from '../types/generation';
import type { Action, SpeechAction } from '../types/action';
import type { TeachingAnimationResource } from '../teaching-animation/types';
import { animationManuscriptFingerprint } from '../teaching-animation/resource';
import { compileManuscriptVisualActions, generateManuscriptVisualActions, TEACHING_ANIMATION_VISUAL_ACTION_VERSION, TEACHING_HTML_ANIMATION_VISUAL_ACTION_VERSION, TEACHING_AUTHORED_ANIMATION_VISUAL_ACTION_VERSION } from './manuscript-visual-actions';
import { TEACHING_ANIMATION_ACTION_LIBRARY } from '../teaching-animation/types';
import { preservesTeachingAnimationFacts, restoreTeachingAnimationResources } from './manuscript-teaching-animations';
import { findMissingRequiredTeachingTools, findWhiteboardPlanIssues } from './teaching-tool-plan';
import { rebindTeachingAnimationsAfterSpeechSplit, splitLongSpeechActions } from '../audio/tts-utils';
import { addPageTimingPauses } from './activity-gate';
import { planTeachingAnimations } from '../teaching-animation/timeline';

const outline: SceneOutline = { id: 'page', type: 'slide', title: '观察、比较与解释', description: '真实特征比较', order: 0, keyPoints: [] };
const source = '观察示例的真实特征，比较差异并据此得出结论。';
const text = '先做导入。先看示例。比较差异。得到结论。返回幻灯片。';
const narration: NarrationModuleOutput = { pageId: outline.id,
  segments: [{ id: 'saved', pageId: outline.id, semanticIds: ['comparison'], text }] };
const at = (quote: string) => ({ speechId: 'saved', speechAnchor: { quote, occurrence: 0 } });
function resource(): TeachingAnimationResource {
  return { kind: 'teaching-animation', version: 1, id: 'model-id', title: '观察变化', question: '如何根据差异解释结果？',
    rationale: '需要看清同一示例比较前后的特征', sourceBasis: [source], visualIdea: '放大特征并保留原图比较',
    manuscriptFingerprint: animationManuscriptFingerprint(narration.segments), width: 1280, height: 720,
    layers: [
      { id: 'title', kind: 'text', text: '观察并比较', label: '教学问题', fontSize: 32, width: 600, height: 46 },
      { id: 'shape', kind: 'vector', label: '示例特征轮廓', width: 320, height: 220,
        svg: '<path d="M20 180Q60 20 260 30Q300 160 20 180Z" fill="#e3f2e8" stroke="#16766d" stroke-width="4"/><path d="M20 180L230 50" stroke="#16766d" stroke-width="3"/>' },
      { id: 'result', kind: 'text', text: '根据差异得出结论', label: '推理结论', fontSize: 32, width: 600, height: 46 },
    ], beats: [
      { id: 'observe', goal: '建立共同示例', explanation: '先观察真实特征作为比较依据', durationMs: 800, ...at('先看示例'),
        poses: [{ layerId: 'title', x: 40, y: 30 }, { layerId: 'shape', x: 160, y: 180 }] },
      { id: 'compare', goal: '放大差异', explanation: '比较已经观察到的区别', durationMs: 800, ...at('比较差异'),
        poses: [{ layerId: 'title', x: 40, y: 30 }, { layerId: 'shape', x: 360, y: 180, scale: 1.2 }] },
      { id: 'conclude', goal: '解释结果', explanation: '依据比较结果得出结论', durationMs: 800, ...at('得到结论'),
        poses: [{ layerId: 'title', x: 40, y: 30 }, { layerId: 'shape', x: 360, y: 180, scale: 1.2 }, { layerId: 'result', x: 40, y: 540 }] },
    ], exit: at('返回幻灯片') };
}
const content: GeneratedSlideContent = { elements: [{ id: 'ppt-rule', type: 'text', content: '比较规则', left: 0, top: 0,
  width: 500, height: 100, rotate: 0, defaultFontName: 'Noto Sans SC', defaultColor: '#000000' }] };
const output = (animation: unknown = resource()) => ({ pageId: outline.id, cues: [], teachingAnimations: [animation] });
const compile = (value: unknown = output(), configuredOutline = outline) => compileManuscriptVisualActions({ outline: configuredOutline,
  content, narration, teachingAnimationPolicy: true, reasoningPolicy: true, output: value });
const speeches = (actions: Action[]) => actions.filter((action): action is SpeechAction => action.type === 'speech');

describe('independent instructional animation authoring', () => {
  it('saves a scene with anchored beats separately from all whiteboard actions and preserves the manuscript', () => {
    const result = compile();
    expect(result.issues).toEqual([]);
    expect(result.actions).toEqual([{ id: 'saved', type: 'speech', text }]);
    expect(result.teachingAnimations).toHaveLength(1);
    expect(result.teachingAnimations?.[0].id).toBe('page:teaching-animation-0001');
    expect(result.teachingAnimations?.[0].beats).toEqual(resource().beats);
    expect(result.teachingAnimations?.[0].manuscriptFingerprint).toBe(animationManuscriptFingerprint(narration.segments));
    expect(narration.segments[0].text).toBe(text);
  });

  it('preserves PPT guidance as a fallback over the animation interval including cues that start before it', () => {
    const cue = { type: 'spotlight', target: { elementId: 'ppt-rule' }, ...at('先做导入'), endSpeechAnchor: { quote: '比较差异' } };
    const result = compile({ ...output(), cues: [cue, { type: 'spotlight', target: { elementId: 'ppt-rule' }, ...at('返回幻灯片') }] });
    expect(result.actions.filter((action) => action.type === 'spotlight')).toHaveLength(2);
    expect(result.actions.find((action) => action.type === 'spotlight')?.speechAnchor?.quote).toBe('先做导入');
    expect(result.issues.some((issue) => issue.message.includes('与教学动画'))).toBe(false);
    expect(speeches(result.actions)).toEqual([{ id: 'saved', type: 'speech', text }]);
  });

  it('authors and persists both PPT spotlight and laser around a complete animation without another model request', async () => {
    const slide: GeneratedSlideContent = { elements: [...content.elements, { id: 'ppt-illustration', type: 'image',
      src: 'data:image/png;base64,aW1hZ2U=', left: 550, top: 100, width: 200, height: 200, rotate: 0, fixedRatio: true }] };
    const cues = [
      { type: 'spotlight', target: { elementId: 'ppt-rule' }, ...at('先做导入') },
      { type: 'laser', target: { elementId: 'ppt-illustration' }, ...at('返回幻灯片') },
    ];
    const aiCall = vi.fn(async (_system: string, prompt: string) => {
      expect(JSON.parse(prompt).pptGuidance.policy).toBe('ppt-guidance-with-animation-v1');
      return JSON.stringify({ ...output(), cues });
    });
    const onFirstDraft = vi.fn();
    const result = await generateManuscriptVisualActions({ outline, content: slide, narration,
      teachingAnimationPolicy: true, teachingSourceContext: source, aiCall, onFirstDraft });
    expect(aiCall).toHaveBeenCalledOnce();
    expect(result.teachingAnimations).toHaveLength(1);
    expect(result.actions).toContainEqual(expect.objectContaining({ type: 'spotlight', elementId: 'ppt-rule',
      speechAnchor: { quote: '先做导入', occurrence: 0 } }));
    expect(result.actions).toContainEqual(expect.objectContaining({ type: 'laser', elementId: 'ppt-illustration',
      speechAnchor: { quote: '返回幻灯片', occurrence: 0 } }));
    expect(onFirstDraft).toHaveBeenCalledWith(expect.objectContaining({ actions: result.actions }));
    expect(speeches(result.actions)).toEqual([{ id: 'saved', type: 'speech', text }]);
  });

  it('fulfills an explicitly associated legacy board intent through the independent resource contract', () => {
    const configured: SceneOutline = { ...outline, teachingToolPlan: [{ id: 'required-comparison', tool: 'whiteboard',
      trigger: '比较时', purpose: '解释真实差异', content: ['示例特征轮廓', '根据差异得出结论'], required: true,
      whiteboard: { title: '旧板面', steps: [{ content: '旧行布局', ...at('先看示例') }], exit: at('返回幻灯片') } }] };
    const animation = { ...resource(), planId: 'required-comparison' };
    const result = compile(output(animation), configured);
    expect(result.issues).toEqual([]);
    expect(findWhiteboardPlanIssues(configured.teachingToolPlan![0], result.actions, undefined, result.teachingAnimations)).toEqual([]);
    expect(findMissingRequiredTeachingTools(configured, { sceneType: 'slide', actions: result.actions,
      teachingAnimations: result.teachingAnimations })).toEqual([]);
    expect(findMissingRequiredTeachingTools(configured, { sceneType: 'slide', actions: result.actions,
      teachingAnimations: [{ ...result.teachingAnimations![0], planId: 'another-plan' }] })).toEqual(['whiteboard']);
  });

  it('retains invalid binding and readable first-draft diagnostics without editing speech or deleting beats', () => {
    const broken = resource(); broken.beats[1].speechAnchor.quote = '未保存的短语';
    const cue = { type: 'spotlight', target: { elementId: 'ppt-rule' }, ...at('比较差异') };
    const result = compile({ ...output(broken), cues: [cue] });
    expect(result.issues.some((issue) => issue.message.includes('准确短语'))).toBe(true);
    expect(result.teachingAnimations?.[0].beats).toHaveLength(3);
    expect(result.actions.find((action) => action.type === 'spotlight')).toMatchObject({ speechAnchor: { quote: '比较差异' } });
    expect(speeches(result.actions)).toEqual([{ id: 'saved', type: 'speech', text }]);
    const unsafe = resource(); unsafe.layers[1] = { ...unsafe.layers[1], kind: 'vector', svg: '<script>alert(1)</script>' };
    expect(compile(output(unsafe)).teachingAnimations).toEqual([]);
  });

  it('keeps PPT cues after the earlier resource when runtime must skip an overlapping later resource', () => {
    const first = resource(); first.layers = first.layers.slice(0, 2); first.beats = first.beats.slice(0, 2); first.exit = at('得到结论');
    const second = resource(); second.title = '重叠的第二个资源'; second.beats = second.beats.slice(1);
    const result = compile({ pageId: outline.id, teachingAnimations: [first, second],
      cues: [{ type: 'spotlight', target: { elementId: 'ppt-rule' }, ...at('得到结论') }] });
    expect(result.teachingAnimations).toHaveLength(2);
    expect(result.issues.some((issue) => issue.message.includes('与上一资源'))).toBe(true);
    expect(result.actions.find((action) => action.type === 'spotlight')).toMatchObject({ speechAnchor: { quote: '得到结论' } });
    expect(planTeachingAnimations({ actions: result.actions, teachingAnimations: result.teachingAnimations }).resources).toHaveLength(1);
  });

  it('repairs one affected animation once and leaves saved speech and other resources intact', async () => {
    const broken = resource(); broken.beats[1].speechAnchor.quote = 'missing';
    const aiCall = vi.fn().mockResolvedValueOnce(JSON.stringify(output(broken)))
      .mockResolvedValueOnce(JSON.stringify({ pageId: outline.id, repairs: [{ index: 0, resource: resource() }] }));
    const result = await generateManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: true,
      teachingSourceContext: source, aiCall });
    expect(aiCall).toHaveBeenCalledTimes(2);
    expect(aiCall.mock.calls[0][0]).toContain('Return only JSON');
    expect(aiCall.mock.calls[0][0]).toContain('topic-specific vector illustrations');
    expect(aiCall.mock.calls[0][0]).not.toContain('TEACHING_DEMONSTRATION_V1');
    expect(aiCall.mock.calls[1][0]).toContain('LOCAL_TEACHING_ANIMATION_REPAIR');
    expect(result.issues).toEqual([]);
    expect(speeches(result.actions)).toEqual([{ id: 'saved', type: 'speech', text }]);
  });

  it.each(['text', 'beat', 'font', 'early-answer'] as const)('keeps the original draft if local repair drops or weakens %s', async (mutation) => {
    const broken = resource(); broken.beats[1].speechAnchor.quote = 'missing';
    const candidate = resource();
    if (mutation === 'text' && candidate.layers[2].kind === 'text') candidate.layers[2].text = '缩短';
    if (mutation === 'beat') candidate.beats.splice(1, 1);
    if (mutation === 'font' && candidate.layers[2].kind === 'text') candidate.layers[2].fontSize = 28;
    if (mutation === 'early-answer') candidate.beats[0].poses.push({ layerId: 'result', x: 40, y: 540 });
    expect(preservesTeachingAnimationFacts(broken, candidate)).toBe(false);
    const aiCall = vi.fn().mockResolvedValueOnce(JSON.stringify(output(broken)))
      .mockResolvedValueOnce(JSON.stringify({ pageId: outline.id, repairs: [{ index: 0, resource: candidate }] }));
    const result = await generateManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: true,
      teachingSourceContext: source, aiCall });
    expect(aiCall).toHaveBeenCalledTimes(2);
    expect(result.teachingAnimations).toEqual(compile(output(broken)).teachingAnimations);
    expect(result.issues.some((issue) => issue.message.includes('准确短语'))).toBe(true);
  });

  it('allows a local repair to restore an omitted unambiguous layer discriminator without changing its fact', async () => {
    const original = resource();
    const missingKind = JSON.parse(JSON.stringify(original));
    delete missingKind.layers[2].kind;
    expect(preservesTeachingAnimationFacts(missingKind, original)).toBe(true);
    missingKind.beats[1].speechAnchor.quote = 'missing';
    const aiCall = vi.fn().mockResolvedValueOnce(JSON.stringify(output(missingKind)))
      .mockResolvedValueOnce(JSON.stringify({ pageId: outline.id, repairs: [{ index: 0, resource: original }] }));
    const result = await generateManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: true,
      teachingSourceContext: source, aiCall });
    expect(aiCall).toHaveBeenCalledTimes(2);
    expect(result.issues).toEqual([]);
    expect(result.teachingAnimations?.[0].layers[2]).toEqual(original.layers[2]);
    expect(speeches(result.actions)).toEqual([{ id: 'saved', type: 'speech', text }]);
  });

  it.each(['text', 'font', 'ambiguous-original', 'ambiguous-repair', 'explicit-kind'] as const)(
    'does not let an omitted kind bypass fact preservation: %s', (mutation) => {
      const original = JSON.parse(JSON.stringify(resource()));
      const candidate = JSON.parse(JSON.stringify(resource()));
      delete original.layers[2].kind;
      if (mutation === 'text') candidate.layers[2].text = '不同结论';
      if (mutation === 'font') candidate.layers[2].fontSize = 28;
      if (mutation === 'ambiguous-original') original.layers[2].svg = '<rect width="40" height="40"/>';
      if (mutation === 'ambiguous-repair') {
        delete candidate.layers[2].kind;
        candidate.layers[2].svg = '<rect width="40" height="40"/>';
      }
      if (mutation === 'explicit-kind') candidate.layers[2].kind = 'vector';
      expect(preservesTeachingAnimationFacts(original, candidate)).toBe(false);
    },
  );

  it('reports unsupported evidence and leaves ordinary recap pages on the PPT', async () => {
    const unsupported = resource(); unsupported.sourceBasis = ['原资料未给出的事实'];
    const aiCall = vi.fn().mockResolvedValue(JSON.stringify(output(unsupported)));
    const result = await generateManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: true,
      teachingSourceContext: source, aiCall });
    expect(result.issues.some((issue) => issue.message.includes('实际采用的来源'))).toBe(true);
    aiCall.mockClear().mockResolvedValue(JSON.stringify({ pageId: outline.id, cues: [], teachingAnimations: [] }));
    const recap = await generateManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: true, aiCall });
    expect(aiCall).toHaveBeenCalledTimes(1);
    expect(recap.teachingAnimations).toEqual([]);
    expect(recap.actions).toEqual([{ id: 'saved', type: 'speech', text }]);
  });

  it('restores resource checkpoints by exact manuscript identity, including an explicit empty resource list', () => {
    const result = compile();
    const saved = JSON.parse(JSON.stringify({ actions: result.actions, teachingAnimations: result.teachingAnimations,
      visualActionRevision: TEACHING_ANIMATION_VISUAL_ACTION_VERSION })) as typeof result;
    expect(restoreTeachingAnimationResources(saved.teachingAnimations, saved.actions)).toEqual(result.teachingAnimations);
    expect(restoreTeachingAnimationResources([], saved.actions)).toEqual([]);
    expect(restoreTeachingAnimationResources(undefined, saved.actions)).toBeUndefined();
    expect(restoreTeachingAnimationResources(saved.teachingAnimations, [{ id: 'saved', type: 'speech', text: `${text}改动` }])).toBeUndefined();
  });

  it('keeps generated resources usable after the real assembler adds silent reflection and transition actions', () => {
    const result = compile();
    const timed = addPageTimingPauses({ ...outline,
      timingPlan: { studentActivitySec: 30, transitionSec: 3 } as NonNullable<SceneOutline['timingPlan']> }, result.actions);
    expect(speeches(timed).filter((speech) => speech.text === '')).toHaveLength(2);
    expect(restoreTeachingAnimationResources(result.teachingAnimations, timed)).toEqual(result.teachingAnimations);
    const plan = planTeachingAnimations({ actions: timed, teachingAnimations: result.teachingAnimations });
    expect(plan.diagnostics).toEqual([]);
    expect(plan.resources).toHaveLength(1);
  });
});

function htmlResource(): TeachingAnimationResource {
  const original = resource();
  return { ...original, version: 2, layers: [], scene: {
    html: '<section class="scene"><h2 data-node="question">观察并比较</h2><p data-node="feature">示例特征</p><p data-node="result">根据差异得出结论</p></section>',
    css: '.scene{display:flex;flex-direction:column;gap:24px;padding:32px;font-size:32px;line-height:1.4}',
  }, beats: original.beats.map((beat, index) => ({ ...beat, poses: [],
    states: [{ nodeId: 'question' }, { nodeId: 'feature', emphasis: index === 1 }, ...(index === 2 ? [{ nodeId: 'result', emphasis: true }] : [])],
  })) };
}
const compileHtml = (animation: unknown = htmlResource()) => compileManuscriptVisualActions({ outline, content, narration,
  teachingAnimationPolicy: 'teaching-animation-v2', reasoningPolicy: true, output: output(animation) });

function authoredResource(): TeachingAnimationResource {
  const resource = htmlResource();
  return { ...resource, actionPolicy: 'authored-v1', beats: resource.beats.map((beat) => ({ ...beat,
    states: beat.states?.map(({ nodeId, visible }) => ({ nodeId, ...(visible === undefined ? {} : { visible }) })),
  })) };
}

describe('model-chosen teaching actions v3', () => {
  it('shares executable effects with authoring and permits natural appearance without an action quota', async () => {
    const animation = authoredResource();
    animation.beats[0].actions = [{ nodeId: 'feature', effect: 'pop', reason: '轻微出现帮助学生定位本轮观察的示例', at: 0, durationMs: 240 }];
    const aiCall = vi.fn().mockResolvedValue(JSON.stringify(output(animation)));
    const result = await generateManuscriptVisualActions({ outline, content, narration,
      teachingAnimationPolicy: 'teaching-animation-v3', teachingSourceContext: source, aiCall });
    expect(aiCall).toHaveBeenCalledOnce();
    const [system] = aiCall.mock.calls[0];
    expect(system).toContain('INDEPENDENT_TEACHING_AUTHORED_ANIMATION_V3');
    expect(system).toContain(JSON.stringify(TEACHING_ANIMATION_ACTION_LIBRARY));
    expect(system).toContain('no action is a valid default');
    expect(system).toContain('no action quota');
    expect(system).toContain('host never splits text mechanically by character');
    expect(system).toContain('No legacy emphasis/draw/fromNodeId/rotate/rotateOrigin/trace in states');
    expect(system).toContain('must begin with an explicit at:0 complete initial composition');
    expect(system).toContain('direction:"in"|"out"');
    expect(system).toContain('Avoid a large border around every word');
    expect(system).not.toContain('Each beat should use the whole available field of view');
    expect(system).not.toContain('INDEPENDENT_TEACHING_HTML_ANIMATION_V2:');
    expect(result.issues).toEqual([]);
    expect(result.teachingAnimations?.[0]).toMatchObject({ version: 2, actionPolicy: 'authored-v1' });
    expect(result.teachingAnimations?.[0].beats[1].actions).toBeUndefined();
    expect(result.actions).toEqual([{ id: 'saved', type: 'speech', text }]);
    expect(TEACHING_AUTHORED_ANIMATION_VISUAL_ACTION_VERSION).not.toBe(TEACHING_HTML_ANIMATION_VISUAL_ACTION_VERSION);
  });

  it('keeps no-motion resources and explicit absence as valid distinct checkpoints without upgrading old resources', () => {
    const result = compileManuscriptVisualActions({ outline, content, narration,
      teachingAnimationPolicy: 'teaching-animation-v3', output: output(authoredResource()) });
    expect(result.issues).toEqual([]);
    expect(result.teachingAnimations?.[0].beats.every((beat) => !beat.actions?.length)).toBe(true);
    expect(restoreTeachingAnimationResources(result.teachingAnimations, result.actions, 'teaching-animation-v3')).toEqual(result.teachingAnimations);
    expect(restoreTeachingAnimationResources(result.teachingAnimations, result.actions, 'teaching-animation-v2')).toBeUndefined();
    const old = compileHtml();
    expect(restoreTeachingAnimationResources(old.teachingAnimations, old.actions, 'teaching-animation-v2')).toEqual(old.teachingAnimations);
    expect(restoreTeachingAnimationResources(old.teachingAnimations, old.actions, 'teaching-animation-v3')).toBeUndefined();
    expect(restoreTeachingAnimationResources([], old.actions, 'teaching-animation-v3')).toEqual([]);
    expect(restoreTeachingAnimationResources(undefined, old.actions, 'teaching-animation-v3')).toBeUndefined();
  });

  it('passes the actual page plan purpose to the model and accepts a recap staying on PPT without a repair', async () => {
    const configured: SceneOutline = { ...outline, teachingBrief: { teachingPlan: { purpose: '已有总结在PPT直接回顾，不再开启动画。' } } as SceneOutline['teachingBrief'] };
    const aiCall = vi.fn().mockResolvedValue(JSON.stringify({ pageId: outline.id, cues: [], teachingAnimations: [] }));
    const result = await generateManuscriptVisualActions({ outline: configured, content, narration,
      teachingAnimationPolicy: 'teaching-animation-v3', teachingSourceContext: source, aiCall });
    expect(aiCall).toHaveBeenCalledOnce();
    const request = JSON.parse(aiCall.mock.calls[0][1]);
    expect(request.planningDecision).toBe('unplanned');
    expect(request.pageTeachingPlan.purpose).toBe('已有总结在PPT直接回顾，不再开启动画。');
    expect(aiCall.mock.calls[0][0]).toContain('existing instruction to remain on PPT or not reopen an animation is authoritative');
    expect(result.teachingAnimations).toEqual([]);
    expect(result.issues).toEqual([]);
  });

  it('honors an explicit plan without a board and preserves the original PPT guidance', () => {
    const result = compileManuscriptVisualActions({ outline: { ...outline, teachingToolPlan: [] }, content, narration,
      teachingAnimationPolicy: 'teaching-animation-v3', output: { ...output(authoredResource()),
        cues: [{ type: 'spotlight', target: { elementId: 'ppt-rule' }, ...at('比较差异') }] } });
    expect(result.teachingAnimations).toEqual([]);
    expect(result.issues.some((issue) => issue.message.includes('已有教学计划未安排白板'))).toBe(true);
    expect(result.actions.some((action) => action.type === 'spotlight')).toBe(true);
  });

  it('requires the distinct authored action policy instead of silently reusing legacy implicit effects', () => {
    const result = compileManuscriptVisualActions({ outline, content, narration,
      teachingAnimationPolicy: 'teaching-animation-v3', output: output(htmlResource()) });
    expect(result.teachingAnimations).toEqual([]);
    expect(result.issues.some((issue) => issue.message.includes('authored-v1'))).toBe(true);
  });

  it('rejects a local repair that removes a semantic move despite identical facts and final states', async () => {
    const original = authoredResource();
    original.scene!.html = original.scene!.html.replace('根据差异得出结论', '示例特征');
    original.beats[2].actions = [{ nodeId: 'result', effect: 'move', fromNodeId: 'feature', reason: '把同一示例特征复制到结果处作对应比较', at: 0, durationMs: 400 }];
    const repaired = structuredClone(original); repaired.beats[2].actions = [];
    expect(preservesTeachingAnimationFacts(original, repaired)).toBe(false);
    const retimed = structuredClone(original); retimed.beats[2].actions![0].at = 0.1; retimed.beats[2].actions![0].durationMs = 300;
    expect(preservesTeachingAnimationFacts(original, retimed)).toBe(true);
    const broken = structuredClone(original); broken.beats[1].speechAnchor.quote = '未保存的比较短语';
    const aiCall = vi.fn().mockResolvedValueOnce(JSON.stringify(output(broken)))
      .mockResolvedValueOnce(JSON.stringify({ pageId: outline.id, repairs: [{ index: 0, resource: repaired }] }));
    const result = await generateManuscriptVisualActions({ outline, content, narration,
      teachingAnimationPolicy: 'teaching-animation-v3', teachingSourceContext: source, aiCall });
    expect(aiCall).toHaveBeenCalledTimes(2);
    expect(result.issues.length).toBeGreaterThan(0);
    expect(aiCall.mock.calls[1][0]).toContain('never delete the action');
    expect(result.teachingAnimations?.[0].beats[2].actions).toEqual(original.beats[2].actions);
    expect(result.actions).toEqual([{ id: 'saved', type: 'speech', text }]);
  });

  it('preserves a chosen temporary-aid exit rather than changing it into an entrance during repair', () => {
    const original = authoredResource();
    original.beats[1].states = [{ nodeId: 'question' }];
    original.beats[1].keyframes = [{ at: 0, poses: [], states: [{ nodeId: 'question' }, { nodeId: 'feature' }] }];
    original.beats[1].actions = [{ nodeId: 'feature', effect: 'fade', direction: 'out', reason: '撤去已经完成的临时观察提示', at: 0, durationMs: 240 }];
    const compiled = compileManuscriptVisualActions({ outline, content, narration,
      teachingAnimationPolicy: 'teaching-animation-v3', output: output(original) });
    expect(compiled.issues).toEqual([]);
    const changed = structuredClone(original);
    changed.beats[1].actions![0] = { nodeId: 'feature', effect: 'fade', direction: 'in', reason: '撤去已经完成的临时观察提示', at: 0, durationMs: 240 };
    expect(preservesTeachingAnimationFacts(original, changed)).toBe(false);
    const retimed = structuredClone(original); retimed.beats[1].actions![0].durationMs = 320;
    expect(preservesTeachingAnimationFacts(original, retimed)).toBe(true);
  });
});

describe('HTML teaching animation v2 generation', () => {
  it('compiles semantic HTML independently from old layer coordinates and preserves saved speech exactly', async () => {
    const aiCall = vi.fn().mockResolvedValue(JSON.stringify(output(htmlResource())));
    const result = await generateManuscriptVisualActions({ outline, content, narration,
      teachingAnimationPolicy: 'teaching-animation-v2', teachingSourceContext: source, aiCall });
    expect(aiCall).toHaveBeenCalledOnce();
    expect(aiCall.mock.calls[0][0]).toContain('INDEPENDENT_TEACHING_HTML_ANIMATION_V2');
    expect(aiCall.mock.calls[0][0]).toContain('SPEECH_SYNCHRONIZED_ATOMIC_EVENTS');
    expect(aiCall.mock.calls[0][0]).toContain('data-math');
    expect(aiCall.mock.calls[0][0]).toContain('endSpeechAnchor');
    expect(aiCall.mock.calls[0][0]).toContain('occurrence is ZERO-BASED');
    expect(aiCall.mock.calls[0][0]).toContain('first or unique exact match is occurrence:0');
    expect(aiCall.mock.calls[0][0]).toContain('EQUIVALENCE_INVARIANT');
    expect(aiCall.mock.calls[0][0]).toContain('Never update only one side while retaining an equals sign');
    expect(aiCall.mock.calls[0][0]).toContain('only after BOTH sides of the new equivalent equation are established');
    expect(aiCall.mock.calls[0][0]).toContain('SAFE_SEMANTIC_TRANSFER');
    expect(aiCall.mock.calls[0][0]).toContain('moving teaching text never crosses other already taught text');
    expect(aiCall.mock.calls[0][0]).toContain('retain the original array and necessary context');
    expect(aiCall.mock.calls[0][0]).toContain('negative branch skips addition, not the loop');
    expect(aiCall.mock.calls[0][0]).not.toContain('INDEPENDENT_TEACHING_ANIMATION_V1:');
    expect(result.issues).toEqual([]);
    expect(result.teachingAnimations?.[0]).toMatchObject({ version: 2, scene: htmlResource().scene, layers: [] });
    expect(result.teachingAnimations?.[0].beats.every((beat) => beat.poses.length === 0 && beat.states?.length)).toBe(true);
    expect(result.actions).toEqual([{ id: 'saved', type: 'speech', text }]);
    expect(TEACHING_HTML_ANIMATION_VISUAL_ACTION_VERSION).not.toBe(TEACHING_ANIMATION_VISUAL_ACTION_VERSION);
    expect(compile(output(htmlResource())).teachingAnimations).toEqual([]);
    expect(compileHtml(resource()).teachingAnimations).toEqual([]);
  });

  it.each(['missing', 'before-start', 'next-event', 'after-exit'] as const)('diagnoses an invalid %s event end without rewriting or deleting the draft', (failure) => {
    const animation = htmlResource();
    if (failure === 'missing') animation.beats[0].endSpeechAnchor = { quote: '原讲稿没有这句话' };
    if (failure === 'before-start') animation.beats[1].endSpeechAnchor = { quote: '先看示例' };
    if (failure === 'next-event') animation.beats[0].endSpeechAnchor = { quote: '比较差异' };
    if (failure === 'after-exit') animation.beats[2].endSpeechAnchor = { quote: '返回幻灯片' };
    const result = compileHtml(animation);
    expect(result.issues.some((issue) => issue.message.includes('结束短语无效'))).toBe(true);
    expect(result.teachingAnimations).toHaveLength(1);
    expect(result.teachingAnimations?.[0].beats).toHaveLength(3);
    expect(result.actions).toEqual([{ id: 'saved', type: 'speech', text }]);
  });

  it('reports every explicit one-based anchor even when malformed CSS prevents scene parsing, without guessing an occurrence', () => {
    const animation = htmlResource();
    animation.scene!.css += '.scene{position:absolute}';
    for (const beat of animation.beats) beat.speechAnchor.occurrence = 1;
    animation.beats[0].endSpeechAnchor = { quote: '先看示例', occurrence: 1 };
    animation.exit.speechAnchor.occurrence = 1;
    const before = structuredClone(animation);
    const result = compileHtml(animation);
    expect(result.teachingAnimations).toEqual([]);
    for (const quote of ['先看示例', '比较差异', '得到结论', '返回幻灯片']) expect(result.issues.some((issue) =>
      issue.message.includes(`quote="${quote}"`) && issue.message.includes('occurrence=1')
      && issue.message.includes('精确匹配1次，可用 occurrence=0'))).toBe(true);
    expect(result.issues.some((issue) => issue.message.includes('终点') && issue.message.includes('quote="先看示例"'))).toBe(true);
    expect(result.issues.some((issue) => issue.message.includes('返回PPT锚点'))).toBe(true);
    expect(result.issues.some((issue) => issue.message.includes('position') && issue.message.includes('absolute'))).toBe(true);
    expect(animation).toEqual(before);
    expect(result.actions).toEqual([{ id: 'saved', type: 'speech', text }]);
  });

  it('accepts readable large formulas and ordinary grid alignment while retaining the 24px minimum', () => {
    const animation = htmlResource();
    animation.scene!.css = '.scene{display:grid;justify-items:center;place-content:center;font-size:112px;line-height:1.1}';
    expect(compileHtml(animation).issues).toEqual([]);
    animation.scene!.css = '.scene{display:grid;font-size:23px;line-height:1.1}';
    const rejected = compileHtml(animation);
    expect(rejected.teachingAnimations).toEqual([]);
    expect(rejected.issues.some((issue) => issue.message.includes('font-size') && issue.message.includes('23'))).toBe(true);
  });

  it('pinpoints unsafe HTML instead of describing it only as an invalid resource', () => {
    const animation = htmlResource();
    animation.scene!.html = animation.scene!.html.replace('data-node="feature"', 'data-node="feature" onclick="alert(1)"');
    const result = compileHtml(animation);
    expect(result.teachingAnimations).toEqual([]);
    expect(result.issues.some((issue) => issue.message.includes('onclick'))).toBe(true);
    expect(result.actions).toEqual([{ id: 'saved', type: 'speech', text }]);
  });

  it('distinguishes missing speech identity and absent phrases from a legitimate second exact match', () => {
    const invalid = htmlResource(); invalid.beats[0].speechId = 'wrong-speech-id';
    invalid.beats[1].speechAnchor = { quote: '未讲过的操作', occurrence: 0 };
    const result = compileHtml(invalid);
    expect(result.issues.some((issue) => issue.message.includes('speechId="wrong-speech-id"')
      && issue.message.includes('语音片段不存在，可用 speechId=saved'))).toBe(true);
    expect(result.issues.some((issue) => issue.message.includes('quote="未讲过的操作"')
      && issue.message.includes('精确匹配0次，可用 occurrence=无'))).toBe(true);
    const repeatedNarration = structuredClone(narration);
    repeatedNarration.segments[0].text = `先看示例。${text}`;
    const repeated = htmlResource(); repeated.beats[0].speechAnchor.occurrence = 1;
    const valid = compileManuscriptVisualActions({ outline, content, narration: repeatedNarration,
      teachingAnimationPolicy: 'teaching-animation-v2', output: output(repeated) });
    expect(valid.issues).toEqual([]);
    expect(valid.teachingAnimations?.[0].beats[0].speechAnchor.occurrence).toBe(1);
  });

  it('gives the sole local repair exact binding counts even when its first scene cannot parse', async () => {
    const original = htmlResource(); original.scene!.css += '.scene{position:absolute}';
    for (const beat of original.beats) beat.speechAnchor.occurrence = 1;
    original.exit.speechAnchor.occurrence = 1;
    const aiCall = vi.fn().mockResolvedValueOnce(JSON.stringify(output(original)))
      .mockResolvedValueOnce(JSON.stringify({ pageId: outline.id, repairs: [{ index: 0, resource: htmlResource() }] }));
    const result = await generateManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: 'teaching-animation-v2',
      teachingSourceContext: source, aiCall });
    expect(aiCall).toHaveBeenCalledTimes(2);
    const repairRequest = JSON.parse(aiCall.mock.calls[1][1]);
    expect(JSON.parse(aiCall.mock.calls[0][1]).renderingConstraints).toMatchObject({
      widthQueries: 'container', minimumBodyFontPx: 24, hostPaddingPx: 24,
      referenceStageSizesIncludingHostPadding: expect.arrayContaining([{ width: 906, height: 516 }]),
    });
    expect(repairRequest.repairTargets[0].diagnostics).toEqual(expect.arrayContaining([
      expect.stringContaining('quote="先看示例"，occurrence=1'), expect.stringContaining('精确匹配1次，可用 occurrence=0'),
      expect.stringContaining('position'),
    ]));
    expect(result.issues).toEqual([]);
    expect(result.teachingAnimations).toEqual(compileHtml().teachingAnimations);
    expect(result.actions).toEqual([{ id: 'saved', type: 'speech', text }]);
  });

  it('keeps valid PPT guidance when the HTML event has an invalid end or overlaps its own exit', () => {
    for (const failure of ['event-end', 'exit-overlap']) {
      const animation = htmlResource();
      if (failure === 'event-end') animation.beats[0].endSpeechAnchor = { quote: '比较差异' };
      else animation.beats[2].speechAnchor = { quote: '得到结论。返回幻灯片' };
      const result = compileManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: 'teaching-animation-v2',
        output: { ...output(animation), cues: [{ type: 'spotlight', target: { elementId: 'ppt-rule' }, ...at('比较差异') }] } });
      expect(result.issues.length).toBeGreaterThan(0);
      expect(result.actions.some((action) => action.type === 'spotlight')).toBe(true);
      expect(result.issues.some((issue) => issue.message.includes('与教学动画'))).toBe(false);
    }
  });

  it('accepts a real event end at its own phrase and preserves it in resource checkpoints', () => {
    const animation = htmlResource(); animation.beats[0].endSpeechAnchor = { quote: '先看示例' };
    const result = compileHtml(animation);
    expect(result.issues).toEqual([]);
    expect(restoreTeachingAnimationResources(result.teachingAnimations, result.actions, 'teaching-animation-v2')).toEqual(result.teachingAnimations);
    expect(restoreTeachingAnimationResources(result.teachingAnimations, result.actions, 'teaching-animation-v1')).toBeUndefined();
    const legacy = compile();
    expect(restoreTeachingAnimationResources(legacy.teachingAnimations, legacy.actions, 'teaching-animation-v1')).toEqual(legacy.teachingAnimations);
    expect(restoreTeachingAnimationResources(legacy.teachingAnimations, legacy.actions, 'teaching-animation-v2')).toBeUndefined();
  });

  it('repairs only HTML layout once while retaining exact facts, state visibility and manuscript', async () => {
    const original = htmlResource(); original.scene!.css += '.scene{position:absolute}';
    const aiCall = vi.fn().mockResolvedValueOnce(JSON.stringify(output(original)))
      .mockResolvedValueOnce(JSON.stringify({ pageId: outline.id, repairs: [{ index: 0, resource: htmlResource() }] }));
    expect(preservesTeachingAnimationFacts(original, htmlResource())).toBe(true);
    const result = await generateManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: 'teaching-animation-v2',
      teachingSourceContext: source, aiCall });
    expect(aiCall).toHaveBeenCalledTimes(2);
    expect(result.issues).toEqual([]);
    expect(result.teachingAnimations).toEqual(compileHtml().teachingAnimations);
    expect(result.actions).toEqual([{ id: 'saved', type: 'speech', text }]);
  });

  it.each(['text', 'math', 'code', 'font', 'new-smaller-class', 'early-answer', 'dropped-node'] as const)(
    'rejects a local HTML repair that changes or weakens %s', (failure) => {
      const original = htmlResource();
      original.scene!.html = original.scene!.html.replace('</section>', '<span data-node="formula" data-math="x=4"></span><pre data-node="code">const x = 4;</pre></section>');
      original.beats[2].states!.push({ nodeId: 'formula' }, { nodeId: 'code' });
      const candidate = structuredClone(original);
      if (failure === 'text') candidate.scene!.html = candidate.scene!.html.replace('根据差异得出结论', '另一结论');
      if (failure === 'math') candidate.scene!.html = candidate.scene!.html.replace('x=4', 'x=5');
      if (failure === 'code') candidate.scene!.html = candidate.scene!.html.replace('const x = 4;', 'const x = 5;');
      if (failure === 'font') candidate.scene!.css = candidate.scene!.css.replace('32px;line-height', '24px;line-height');
      if (failure === 'new-smaller-class') candidate.scene!.css += '.scene p{font-size:24px}';
      if (failure === 'early-answer') candidate.beats[0].states!.push({ nodeId: 'result' });
      if (failure === 'dropped-node') candidate.scene!.html = candidate.scene!.html.replace('<p data-node="result">根据差异得出结论</p>', '');
      expect(preservesTeachingAnimationFacts(original, candidate)).toBe(false);
    });

  it('keeps a verbal warning at its original operation scope in the source-grounded authoring request', async () => {
    const warning = '如果只把括号里的某一项除以2，左边就不等于原来的一半，等式也就不再成立。';
    const warningSource = `求解2(x+3)=14。等式两边同时除以同一个非零数，等式仍成立。${warning}两边整体同时除以2得到x+3=7。`;
    const warningSpeech = `先看原式2(x+3)=14。因为2不等于0，等式两边可以同时除以2。${warning}右边14也同时除以2得到7，于是原方程变成x+3=7。回到幻灯片。`;
    const savedNarration: NarrationModuleOutput = { pageId: outline.id,
      segments: [{ ...narration.segments[0], text: warningSpeech }] };
    const animation = htmlResource();
    animation.title = '两边整体同时除以2';
    animation.question = '为什么不能只除括号内某一项？';
    animation.rationale = '需要区分等式两边的整体运算与局部运算范围';
    animation.visualIdea = '保留原方程，准确呈现来源的单项警示，再显示整体除法的结果';
    animation.sourceBasis = [warningSource];
    animation.scene!.html = `<section class="scene"><span data-node="question" data-math="2(x+3)=14"></span><p data-node="feature">${warning}</p><span data-node="result" data-math="x+3=7"></span></section>`;
    animation.beats[0].goal = '建立原方程';
    animation.beats[0].explanation = '先保留原方程的完整左边和右边';
    animation.beats[0].speechAnchor = { quote: '先看原式', occurrence: 0 };
    animation.beats[0].states = [{ nodeId: 'question' }];
    animation.beats[1].goal = '警示某一项的局部除法';
    animation.beats[1].explanation = '准确保留原讲稿警示的对象与运算范围';
    animation.beats[1].speechAnchor = { quote: '如果只把括号里的某一项除以2', occurrence: 0 };
    animation.beats[1].states = [{ nodeId: 'question' }, { nodeId: 'feature' }];
    animation.beats[2].goal = '同时整体除法得到等价方程';
    animation.beats[2].explanation = '两边同时除以非零数2，完整保留x+3=7';
    animation.beats[2].speechAnchor = { quote: '于是原方程变成x+3=7', occurrence: 0 };
    animation.exit.speechAnchor = { quote: '回到幻灯片', occurrence: 0 };
    const aiCall = vi.fn().mockResolvedValue(JSON.stringify(output(animation)));
    const result = await generateManuscriptVisualActions({ outline, content, narration: savedNarration,
      teachingAnimationPolicy: 'teaching-animation-v2', teachingSourceContext: warningSource, aiCall });
    expect(aiCall).toHaveBeenCalledOnce();
    expect(aiCall.mock.calls[0][0]).toContain('SOURCE_GROUNDED_ERROR_SCOPE');
    expect(aiCall.mock.calls[0][0]).toContain('do not invent a new incorrect equation');
    const request = JSON.parse(aiCall.mock.calls[0][1]);
    expect(request.sourceEvidence.adoptedOriginalSources).toBe(warningSource);
    expect(request.segments).toEqual([{ id: 'saved', text: warningSpeech }]);
    expect(result.issues).toEqual([]);
    expect(result.teachingAnimations?.[0].scene?.html).toContain(warning);
    expect(result.actions).toEqual([{ id: 'saved', type: 'speech', text: warningSpeech }]);

    // A bounded layout/binding repair cannot silently broaden this warning
    // from one addend to the complete parenthesized factor.
    const original = structuredClone(animation); original.beats[1].speechAnchor.quote = '未保存的警示短语';
    const broadened = structuredClone(animation);
    broadened.scene!.html = broadened.scene!.html.replace('括号里的某一项', '整个(x+3)');
    expect(preservesTeachingAnimationFacts(original, broadened)).toBe(false);
    const repairCall = vi.fn().mockResolvedValueOnce(JSON.stringify(output(original)))
      .mockResolvedValueOnce(JSON.stringify({ pageId: outline.id, repairs: [{ index: 0, resource: broadened }] }));
    const retained = await generateManuscriptVisualActions({ outline, content, narration: savedNarration,
      teachingAnimationPolicy: 'teaching-animation-v2', teachingSourceContext: warningSource, aiCall: repairCall });
    expect(repairCall).toHaveBeenCalledTimes(2);
    expect(retained.issues.some((issue) => issue.message.includes('准确短语'))).toBe(true);
    expect(retained.teachingAnimations?.[0].scene?.html).toContain(warning);
    expect(retained.teachingAnimations?.[0].scene?.html).not.toContain('整个(x+3)');
    expect(retained.actions).toEqual([{ id: 'saved', type: 'speech', text: warningSpeech }]);
  });

  it('adopts one safe SVG ownership repair without changing original subjects, visible facts or speech', async () => {
    const original = htmlResource();
    original.scene!.html = '<section class="scene"><h2 data-node="question">观察并比较</h2><svg viewBox="0 0 200 120"><circle cx="20" cy="50" r="8" fill="#123456"/><g data-node="feature"><path d="M20 50L160 50" stroke="#123456" stroke-width="4"/></g></svg><p data-node="result">根据差异得出结论</p></section>';
    const repaired = structuredClone(original);
    repaired.scene!.html = repaired.scene!.html.replace('<svg ', '<svg data-node="diagram" ');
    for (const beat of repaired.beats) beat.states!.push({ nodeId: 'diagram' });
    expect(compileHtml(original).teachingAnimations).toEqual([]);
    expect(preservesTeachingAnimationFacts(original, repaired)).toBe(true);
    const aiCall = vi.fn().mockResolvedValueOnce(JSON.stringify(output(original)))
      .mockResolvedValueOnce(JSON.stringify({ pageId: outline.id, repairs: [{ index: 0, resource: repaired }] }));
    const result = await generateManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: 'teaching-animation-v2',
      teachingSourceContext: source, aiCall });
    expect(aiCall).toHaveBeenCalledTimes(2);
    expect(result.issues).toEqual([]);
    expect(result.teachingAnimations?.[0].scene?.html).toContain('<circle');
    expect(result.teachingAnimations).toEqual(compileHtml(repaired).teachingAnimations);
    expect(result.actions).toEqual([{ id: 'saved', type: 'speech', text }]);

    const moved = structuredClone(repaired);
    moved.scene!.html = moved.scene!.html.replace('cx="20"', 'cx="30"').replace('d="M20 50L160 50"', 'd="M30 50L180 50"');
    expect(preservesTeachingAnimationFacts(original, moved)).toBe(true);
  });

  it('permits a transparent wrapper only around existing semantic nodes, with no own teaching claim', () => {
    const original = htmlResource(); const repaired = structuredClone(original);
    repaired.scene!.html = repaired.scene!.html.replace('<h2 ', '<div data-node="structure"><h2 ')
      .replace('<p data-node="result">', '</div><p data-node="result">');
    for (const beat of repaired.beats) beat.states!.push({ nodeId: 'structure' });
    expect(preservesTeachingAnimationFacts(original, repaired)).toBe(true);
    const withOwnClaim = structuredClone(repaired);
    withOwnClaim.scene!.html = withOwnClaim.scene!.html.replace('<div data-node="structure">', '<div data-node="structure">新增结论');
    expect(preservesTeachingAnimationFacts(original, withOwnClaim)).toBe(false);
  });

  it.each(['deleted-contact', 'hidden-contact', 'deleted-duplicate', 'owned-twin-used-as-contact', 'new-fact', 'empty-container', 'hidden-ancestor', 'early-answer', 'smaller-font', 'unsafe-original'] as const)(
    'does not let SVG ownership recovery conceal or weaken %s', (failure) => {
      const original = htmlResource();
      original.scene!.html = '<section class="scene"><h2 data-node="question">观察并比较</h2><svg viewBox="0 0 200 120"><circle cx="20" cy="50" r="8" fill="#123456"/><circle cx="180" cy="50" r="8" fill="#123456"/><g data-node="feature"><path d="M20 50L180 50" stroke="#123456" stroke-width="4"/></g></svg><p data-node="result">根据差异得出结论</p></section>';
      const repaired = structuredClone(original);
      repaired.scene!.html = repaired.scene!.html.replace('<svg ', '<svg data-node="diagram" ');
      for (const beat of repaired.beats) beat.states!.push({ nodeId: 'diagram' });
      if (failure === 'deleted-contact') repaired.scene!.html = repaired.scene!.html.replace(/<circle[^>]*\/>/g, '');
      if (failure === 'hidden-contact') repaired.scene!.html = repaired.scene!.html.replaceAll('fill="#123456"', 'fill="transparent"');
      if (failure === 'deleted-duplicate') repaired.scene!.html = repaired.scene!.html.replace('<circle cx="180" cy="50" r="8" fill="#123456"/>', '');
      if (failure === 'owned-twin-used-as-contact') {
        original.scene!.html = original.scene!.html.replace('<path ', '<circle cx="100" cy="50" r="8" fill="#123456"/><path ');
        repaired.scene!.html = repaired.scene!.html.replace('<path ', '<circle cx="100" cy="50" r="8" fill="#123456"/><path ')
          .replace('<circle cx="180" cy="50" r="8" fill="#123456"/>', '');
      }
      if (failure === 'new-fact') repaired.scene!.html = repaired.scene!.html.replace('<svg ', '<div data-node="new-claim">新增教学命题</div><svg ');
      if (failure === 'empty-container') repaired.scene!.html += '<div data-node="unrelated"></div>';
      if (failure === 'hidden-ancestor') repaired.beats[0].states = repaired.beats[0].states!.filter((state) => state.nodeId !== 'diagram');
      if (failure === 'early-answer') repaired.beats[0].states!.push({ nodeId: 'result' });
      if (failure === 'smaller-font') repaired.scene!.css = repaired.scene!.css.replace('font-size:32px', 'font-size:28px');
      if (failure === 'unsafe-original') original.scene!.html = original.scene!.html.replace('<svg ', '<svg onclick="alert(1)" ');
      expect(preservesTeachingAnimationFacts(original, repaired)).toBe(false);
    });

  it('keeps a failed local HTML repair and its original diagnosable draft from replacing saved facts', async () => {
    const original = htmlResource(); original.beats[1].speechAnchor.quote = 'missing';
    const replacement = htmlResource(); replacement.scene!.html = replacement.scene!.html.replace('根据差异得出结论', '删掉原结论');
    const aiCall = vi.fn().mockResolvedValueOnce(JSON.stringify(output(original)))
      .mockResolvedValueOnce(JSON.stringify({ pageId: outline.id, repairs: [{ index: 0, resource: replacement }] }));
    const result = await generateManuscriptVisualActions({ outline, content, narration, teachingAnimationPolicy: 'teaching-animation-v2',
      teachingSourceContext: source, aiCall });
    expect(aiCall).toHaveBeenCalledTimes(2);
    expect(result.teachingAnimations).toEqual(compileHtml(original).teachingAnimations);
    expect(result.issues.some((issue) => issue.message.includes('准确短语'))).toBe(true);
  });
});

describe('animation beats across provider speech chunks', () => {
  it('protects exact quotes, resolves repeated occurrences and preserves all narration characters', () => {
    const long = `重复短语${'甲'.repeat(700)}。重复短语${'乙'.repeat(700)}。返回片尾。`;
    const actions: Action[] = [{ id: 'saved', type: 'speech', text: long }];
    const animation = resource(); animation.manuscriptFingerprint = animationManuscriptFingerprint(speeches(actions));
    animation.beats = [
      { ...animation.beats[0], speechAnchor: { quote: '重复短语', occurrence: 0 } },
      { ...animation.beats[1], speechAnchor: { quote: '重复短语', occurrence: 1 } },
    ];
    animation.exit = { speechId: 'saved', speechAnchor: { quote: '返回片尾' } };
    const split = splitLongSpeechActions(actions, 'glm-tts', [...animation.beats, animation.exit]);
    expect(speeches(split).map((speech) => speech.text).join('')).toBe(long);
    const rebound = rebindTeachingAnimationsAfterSpeechSplit([animation], actions, split);
    expect(rebound.issues).toEqual([]);
    expect(rebound.teachingAnimations[0].beats[0]).toMatchObject({ speechId: 'saved_tts_1', speechAnchor: { quote: '重复短语', occurrence: 0 } });
    expect(rebound.teachingAnimations[0].beats[1]).toMatchObject({ speechId: 'saved_tts_2', speechAnchor: { quote: '重复短语', occurrence: 0 } });
    expect(rebound.teachingAnimations[0].manuscriptFingerprint).toBe(animationManuscriptFingerprint(speeches(split)));
    expect(rebound.teachingAnimations[0].layers).toEqual(animation.layers);
    expect(restoreTeachingAnimationResources(rebound.teachingAnimations, split)).toEqual(rebound.teachingAnimations);
    expect(rebindTeachingAnimationsAfterSpeechSplit(rebound.teachingAnimations, split, split).teachingAnimations).toEqual(rebound.teachingAnimations);
  });

  it('does not silently bind an impossible quote or stale resource to another chunk', () => {
    const actions: Action[] = [{ id: 'saved', type: 'speech', text: '甲'.repeat(2200) }];
    const animation = resource(); animation.manuscriptFingerprint = animationManuscriptFingerprint(speeches(actions));
    animation.beats[0].speechAnchor = { quote: '甲'.repeat(1100), occurrence: 0 };
    const split = splitLongSpeechActions(actions, 'glm-tts', [...animation.beats, animation.exit]);
    const rebound = rebindTeachingAnimationsAfterSpeechSplit([animation], actions, split);
    expect(rebound.issues.length).toBeGreaterThan(0);
    expect(rebound.teachingAnimations[0].beats[0].speechId).toBe('saved');
    expect(speeches(split).map((speech) => speech.text).join('')).toBe(speeches(actions)[0].text);
    const stale = rebindTeachingAnimationsAfterSpeechSplit([resource()], actions, split);
    expect(stale.issues[0]).toContain('讲稿版本不一致');
    expect(stale.teachingAnimations[0]).toEqual(resource());
  });
});


describe('independent animation draft and repair boundaries', () => {
  it.each([
    Object.assign(new Error('provider request timed out'), { code: 'LLM_REQUEST_TIMEOUT', isRetryable: false }),
    Object.assign(new Error('stream idle timeout'), { code: 'LLM_STREAM_IDLE_TIMEOUT', isRetryable: false }),
    Object.assign(new Error('previous request already started'), { code: 'LLM_RETRY_BUDGET_EXHAUSTED', isRetryable: false }),
    Object.assign(new Error('service unavailable'), { statusCode: 503 }),
    Object.assign(new Error('too many requests'), { statusCode: 429 }),
  ])('saves the executable draft before a recoverable repair failure: %s', async (failure) => {
    const broken = resource(); broken.beats[1].speechAnchor.quote = 'missing';
    const saved: string[] = [];
    const aiCall = vi.fn().mockResolvedValue(JSON.stringify(output(broken)));
    const onFirstDraft = vi.fn(async (draft) => { saved.push('draft'); expect(draft.actions).toEqual([{ id: 'saved', type: 'speech', text }]); });
    const repairAiCall = vi.fn(async () => { expect(saved).toEqual(['draft']); throw failure; });
    const result = await generateManuscriptVisualActions({ outline, content, narration, aiCall, repairAiCall, onFirstDraft,
      teachingAnimationPolicy: true, teachingSourceContext: source });
    expect(aiCall).toHaveBeenCalledOnce(); expect(repairAiCall).toHaveBeenCalledOnce(); expect(onFirstDraft).toHaveBeenCalledOnce();
    expect(result.actions).toEqual(compile(output(broken)).actions);
    expect(result.teachingAnimations).toEqual(compile(output(broken)).teachingAnimations);
    expect(result.teachingAnimationGeneration).toMatchObject({ stage: 'complete', repairStatus: 'deferred', resourceIds: ['page:teaching-animation-0001'] });
    expect(result.issues.some((issue) => issue.message.includes('不自动重复调用'))).toBe(true);
  });

  it.each([
    new DOMException('cancelled', 'AbortError'),
    Object.assign(new Error('lease lost'), { code: 'GENERATION_LEASE_LOST' }),
    Object.assign(new Error('could not persist response'), { code: 'LLM_RESPONSE_PERSISTENCE_FAILED' }),
    Object.assign(new Error('request identity changed'), { code: 'GENERATION_REQUEST_IDENTITY_MISMATCH' }),
    Object.assign(new Error('unauthorized'), { statusCode: 401 }),
    new Error('timeout wrapper', { cause: Object.assign(new Error('forbidden'), { status: 403 }) }),
  ])('keeps cancellation, durable-state and authorization failures fatal after saving the draft: %s', async (failure) => {
    const broken = resource(); broken.beats[1].speechAnchor.quote = 'missing';
    const onFirstDraft = vi.fn().mockResolvedValue(undefined);
    const repairAiCall = vi.fn().mockRejectedValue(failure);
    await expect(generateManuscriptVisualActions({ outline, content, narration,
      aiCall: vi.fn().mockResolvedValue(JSON.stringify(output(broken))), repairAiCall, onFirstDraft,
      teachingAnimationPolicy: true, teachingSourceContext: source })).rejects.toBe(failure);
    expect(onFirstDraft).toHaveBeenCalledOnce(); expect(repairAiCall).toHaveBeenCalledOnce();
  });

  it('does not attempt an optional repair when the first-draft checkpoint could not be saved', async () => {
    const broken = resource(); broken.beats[1].speechAnchor.quote = 'missing';
    const failure = new Error('checkpoint write failed'); const repairAiCall = vi.fn();
    await expect(generateManuscriptVisualActions({ outline, content, narration,
      aiCall: vi.fn().mockResolvedValue(JSON.stringify(output(broken))), repairAiCall,
      onFirstDraft: vi.fn().mockRejectedValue(failure), teachingAnimationPolicy: true, teachingSourceContext: source })).rejects.toBe(failure);
    expect(repairAiCall).not.toHaveBeenCalled();
  });
});
