import { describe, expect, it, vi } from 'vitest';
import type { PPTElement } from '@openmaic/dsl';
import type { GeneratedSlideContent, SceneOutline } from '../types/generation';
import type { NarrationModuleOutput } from './action-binding-types';
import type { WbDrawTextAction } from '../types/action';
import { compileConfirmedSlideActions, compileManuscriptVisualActions, generateManuscriptVisualActions,
  TEACHER_EXPLANATION_GUIDANCE_VERSION } from './manuscript-visual-actions';
import { actualSlideForNarration } from './teaching-narration';
import { calibrateGeneratedVisualCues } from './semantic-visual-cues';
import { auditWhiteboardLayout } from '../whiteboard/layout';
import { normalizeWhiteboardActionLayout } from './whiteboard-layout';
import { PLANNED_FIRST_PASS_TEACHING_ANIMATION_AUTHORING_VERSION,
  PLANNED_PPT_ROUTING_TEACHING_ANIMATION_AUTHORING_VERSION } from '../teaching-animation/policy';

const outline: SceneOutline = { id: 'page', type: 'slide', title: '核对流程', description: '解释核对与比较', keyPoints: [], order: 0 };
const content: GeneratedSlideContent = { elements: [
  ...['采集', '核验', '判断'].map((text, index) => ({ id: `node-${index}`, type: 'text',
    left: 50 + index * 280, top: 100, width: 220, height: 80, content: `<p>${text}</p>`,
    defaultFontName: 'Noto Sans SC', defaultColor: '#111111' })),
  { id: 'cases', type: 'table', left: 50, top: 230, width: 850, height: 200,
    outline: {}, colWidths: [0.3, 0.7], cellMinHeight: 40,
    data: [['情境', '判断'], ['转载同一篇报道', '一个来源'], ['分别采访当事人', '独立来源']].map((row, i) =>
      row.map((text, j) => ({ id: `cell-${i}-${j}`, colspan: 1, rowspan: 1, text }))) },
] as PPTElement[] };

function narration(text: string): NarrationModuleOutput {
  return { pageId: outline.id, segments: [{ id: 'saved-id', pageId: outline.id, text, semanticIds: ['page:teaching'] }] };
}

function compile(text: string, cues: unknown[]) {
  return compileManuscriptVisualActions({ outline, content, narration: narration(text), output: { pageId: outline.id, cues } });
}

it('preserves rendered spacing and binds only a unique width-equivalent phrase within the same object in v2', () => {
  const spoken = '先看输入。', exact = '输入｜用户请求　明天早上七点';
  const run = (visible: string, quote: string, version: 'progressive-explanation-v1' | 'progressive-explanation-v2') => {
    const page = { ...outline, teachingBrief: { sectionLecturePolicy: version } } as SceneOutline;
    const element = { ...content.elements[0]!, content: `<p>${visible}</p>` } as PPTElement;
    const slide = { elements: [element] };
    expect(actualSlideForNarration(slide, true).elements[0]?.content).toEqual(visible);
    return compileManuscriptVisualActions({ outline: page, content: slide, narration: narration(spoken),
      output: { pageId: page.id, cues: [{ type: 'spotlight', speechId: 'saved-id', speechAnchor: { quote: spoken },
        target: { elementId: element.id, selector: { quote } } }] } });
  };
  const ascii = exact.replace('　', ' ');
  const compiled = run(exact, ascii, 'progressive-explanation-v2');
  expect(compiled.issues).toEqual([]);
  expect(compiled.actions).toContainEqual(expect.objectContaining({ type: 'spotlight', selector: { quote: exact } }));
  for (const result of [run(exact, ascii, 'progressive-explanation-v1'),
    run(exact + '；' + exact, ascii, 'progressive-explanation-v2'), run(exact, ascii + '半', 'progressive-explanation-v2')]) {
    expect(result.actions).toEqual([{ type: 'speech', id: 'saved-id', text: spoken }]);
    expect(result.issues.length).toBeGreaterThan(0);
  }
});

it('keeps a complete observed line when the native manuscript maps into a shared text box', () => {
  const spoken = '入口现在要到哪里找？';
  const fullLine = '查找成本：功能多、菜单层级深时，找入口更费力。';
  const element = { ...content.elements[0]!, content: `<p>回忆：想起和输入命令。</p><p>${fullLine}</p>` } as PPTElement;
  const planned = { ...outline, teachingBrief: { teachingPlan: { teachingSurface: 'ppt' }, manuscript: {
    sectionId: 'section', segmentIds: ['saved-id'], pptCues: [{ segmentId: 'saved-id', speechQuote: spoken, displayQuote: '找入口更费力' }],
  } } } as SceneOutline;
  const draft = { outline: planned, content: { elements: [element] }, narration: narration(spoken) };
  const options = { allowStaticComparison: true, useManuscriptCues: true, bindToNativeTargets: true };
  const legacy = compileConfirmedSlideActions(draft, options);
  expect(legacy?.actions[0]).not.toHaveProperty('selector');
  const precise = compileConfirmedSlideActions({ ...draft, spotlightScopeVersion: 'spotlight-scope-v1' }, options);
  expect(precise?.actions[0]).toMatchObject({ type: 'spotlight', selector: { quote: fullLine }, speechAnchor: { quote: spoken } });
});

it('retains one confirmed method from a line of independent statements separated by dividers', () => {
  const spoken = '如果第一轮没找到正确答案，之后还能找回来吗？';
  const fact = '检索式受候选库与召回限制';
  const element = { ...content.elements[0]!, content: `<p>模板式受句式覆盖限制　｜　${fact}　｜　生成式更灵活，但仍需核查事实</p>` } as PPTElement;
  const planned = { ...outline, teachingBrief: { teachingPlan: { teachingSurface: 'ppt' }, manuscript: {
    sectionId: 'section', segmentIds: ['saved-id'], pptCues: [{ segmentId: 'saved-id', speechQuote: spoken, displayQuote: '候选库与召回' }],
  } } } as SceneOutline;
  const result = compileConfirmedSlideActions({ outline: planned, content: { elements: [element] }, narration: narration(spoken),
    spotlightScopeVersion: 'spotlight-scope-v1' }, { allowStaticComparison: true, useManuscriptCues: true, bindToNativeTargets: true });
  expect(result?.actions[0]).toMatchObject({ type: 'spotlight', selector: { quote: fact } });
});

it('bounds a model-authored whole-box spotlight only for an unambiguous complete spoken observation', async () => {
  const spoken = '功能多、菜单层级深时，找入口更费力。';
  const fullLine = '查找成本：' + spoken;
  const element = { ...content.elements[0]!, content: `<p>回忆：想起和输入命令。</p><p>${fullLine}</p>` } as PPTElement;
  const generate = async (text: string, precise: boolean) => {
    const aiCall = vi.fn().mockResolvedValue(JSON.stringify({ pageId: outline.id, cues: [{ type: 'spotlight',
      target: { elementId: element.id }, speechId: 'saved-id', speechAnchor: { quote: text } }] }));
    const result = await generateManuscriptVisualActions({ outline, content: { elements: [element] }, narration: narration(text),
      enableInteractiveWhiteboard: false, spotlightScopeVersion: precise ? 'spotlight-scope-v1' : undefined, aiCall });
    expect(aiCall).toHaveBeenCalledTimes(1);
    expect(aiCall.mock.calls[0]![0].includes('SPOTLIGHT_SCOPE_V1:')).toBe(precise);
    expect(aiCall.mock.calls[0]![0].includes('use selector.quote only when')).toBe(!precise);
    return result.actions[0];
  };
  expect(await generate(spoken, true)).toMatchObject({ type: 'spotlight', selector: { quote: fullLine } });
  expect(await generate(spoken, false)).not.toHaveProperty('selector');
  expect(await generate('比较回忆和查找这两种负担。', true)).not.toHaveProperty('selector');
});

it('compiles a static spotlight only from unambiguous visible words in the saved narration', () => {
  const planned = { ...outline, teachingBrief: { teachingPlan: { teachingSurface: 'ppt' } } } as SceneOutline;
  const text = '用同一个起点进行测量';
  const caption = { ...content.elements[0]!, content: `<p>测量：${text}</p>` } as PPTElement;
  const draft = { outline: planned, content: { elements: [caption] }, narration: narration(`每次${text}。`) };
  const compiled = compileConfirmedSlideActions(draft);
  expect(compiled?.issues).toEqual([]);
  expect(compiled?.actions).toEqual([
    expect.objectContaining({ type: 'spotlight', elementId: caption.id, speechId: 'saved-id', speechAnchor: { quote: text, occurrence: 0 } }),
    { id: 'saved-id', type: 'speech', text: `每次${text}。` },
  ]);
  expect(compileConfirmedSlideActions({ ...draft, narration: narration(`${text}。${text}。`) })).toBeUndefined();
  expect(compileConfirmedSlideActions({ ...draft, content: { elements: [caption, content.elements.at(-1)!] } })).toBeUndefined();
});

it('uses rendered table rows only when two distinct comparison examples have exact spoken anchors', () => {
  const planned = { ...outline, teachingBrief: { teachingPlan: { teachingSurface: 'ppt' } } } as SceneOutline;
  const first = '只改变车驶过的表面';
  const second = '用同一个起点进行测量';
  const table = { ...content.elements.at(-1)!, data: [['条件'], [first], [second]].map((row, rowIndex) =>
    row.map(text => ({ id: `r-${rowIndex}`, colspan: 1, rowspan: 1, text }))) } as PPTElement;
  const base = narration(`${first}。`);
  const draft = { outline: planned, content: { elements: [table] }, narration: { ...base, segments: [
    ...base.segments, { ...base.segments[0]!, id: 'second', text: `${second}。` },
  ] } };
  const result = compileConfirmedSlideActions(draft, { allowStaticComparison: true });
  expect(result?.actions.filter(action => action.type === 'spotlight')).toEqual([
    expect.objectContaining({ selector: { rowIndex: 1 }, speechId: 'saved-id' }),
    expect.objectContaining({ selector: { rowIndex: 2 }, speechId: 'second' }),
  ]);
  expect(compileConfirmedSlideActions({ ...draft, narration: base }, { allowStaticComparison: true })).toBeUndefined();
});

it('binds a column comparison to its full real row only when the saved speech explains both values', () => {
  const table = { ...content.elements.at(-1)!, data: [['比较项目', '较长', '较短'], ['声音高低', '声音较低', '声音较高']]
    .map((row, i) => row.map((text, j) => ({ id: `cell-${i}-${j}`, colspan: 1, rowspan: 1, text }))) } as PPTElement;
  const pptCues = [{ segmentId: 'saved-id', displayQuote: '声音较低', speechQuote: '听到声音较低' }];
  const planned = { ...outline, teachingBrief: { manuscript: { sectionId: 'section', segmentIds: ['saved-id'], pptCues } } } as SceneOutline;
  const text = '保持拨动幅度相近，较长时听到声音较低，较短时声音较高。';
  const draft = { outline: planned, enableInteractiveWhiteboard: false, narration: narration(text), content: {
    elements: [table], manuscriptCueTargets: [{ cueIndex: 0, elementId: table.id, rowIndex: 1, columnIndex: 1, visibleQuote: '声音较低' }],
  } };
  const options = { allowStaticComparison: true, useManuscriptCues: true, bindToNativeTargets: true };
  const result = compileConfirmedSlideActions(draft, options);
  expect(result?.issues).toEqual([]);
  expect(result?.actions.filter(action => action.type === 'spotlight')).toEqual([
    expect.objectContaining({ elementId: table.id, selector: { rowIndex: 1 }, speechAnchor: { quote: '听到声音较低', occurrence: 0 } }),
  ]);
  expect(result?.actions.filter(action => action.type === 'speech')).toEqual([{ id: 'saved-id', type: 'speech', text }]);
  expect(compileConfirmedSlideActions({ ...draft, narration: narration('较长时听到声音较低。') }, options)).toBeUndefined();
});

it('keeps individually taught values in separate cells even when the segment names both of them', () => {
  const table = { ...content.elements.at(-1)!, data: [['条件', '甲', '乙'], ['观测', '声音较低', '声音较高']]
    .map((row, i) => row.map((text, j) => ({ id: `cell-${i}-${j}`, colspan: 1, rowspan: 1, text }))) } as PPTElement;
  const pptCues = [
    { segmentId: 'saved-id', displayQuote: '声音较低', speechQuote: '先听声音较低' },
    { segmentId: 'saved-id', displayQuote: '声音较高', speechQuote: '再听声音较高' },
  ];
  const planned = { ...outline, teachingBrief: { manuscript: { sectionId: 'section', segmentIds: ['saved-id'], pptCues } } } as SceneOutline;
  const draft = { outline: planned, enableInteractiveWhiteboard: false, narration: narration('先听声音较低，再听声音较高。'),
    content: { elements: [table] } };
  const options = { allowStaticComparison: true, useManuscriptCues: true, bindToNativeTargets: true };
  const result = compileConfirmedSlideActions({ ...draft, spotlightScopeVersion: 'spotlight-scope-v1' }, options);
  expect(result?.actions.filter(action => action.type === 'spotlight').map(action => action.selector)).toEqual([
    { cellId: 'cell-1-1' }, { cellId: 'cell-1-2' },
  ]);
});

it('preserves a complete table when the confirmed focus is an adjacent native evidence block', () => {
  const text = '摆动幅度较大，通常听起来更响。';
  const evidence = { ...content.elements[0]!, content: '<p>摆动幅度较大，通常更响</p>' } as PPTElement;
  const slide = { elements: [evidence, content.elements.at(-1)!] };
  const before = structuredClone(slide);
  const planned = { ...outline, teachingBrief: { teachingPlan: { teachingSurface: 'ppt' }, manuscript: {
    sectionId: 'section', segmentIds: ['saved-id'],
    pptCues: [{ segmentId: 'saved-id', displayQuote: '摆动幅度较大', speechQuote: '摆动幅度较大' }],
  } } } as SceneOutline;
  const draft = { outline: planned, content: slide, narration: narration(text), enableInteractiveWhiteboard: false };
  const result = compileConfirmedSlideActions(draft, { allowStaticComparison: true, useManuscriptCues: true, bindToNativeTargets: true });
  expect(result?.issues).toEqual([]);
  expect(result?.actions.filter(action => action.type === 'spotlight')).toMatchObject([{ elementId: evidence.id }]);
  expect(result?.actions.filter(action => action.type === 'speech')).toEqual([{ id: 'saved-id', type: 'speech', text }]);
  expect(slide).toEqual(before);
  expect(compileConfirmedSlideActions(draft, { allowStaticComparison: true, useManuscriptCues: true })).toBeUndefined();
});

it('adopts authored row transitions with independently worded speech and falls back after a conflicting edit', () => {
  const spoken = '先看同一篇报道的来源。再比较分别采访。看看它们能不能相互核对。';
  const pptCues = [
    { segmentId: 'saved-id', displayQuote: '同一篇报道', speechQuote: '先看同一篇报道' },
    { segmentId: 'saved-id', displayQuote: '独立来源', speechQuote: '再比较分别采访', endSpeechQuote: '相互核对' },
  ];
  const planned = { ...outline, teachingBrief: {
    teachingPlan: { teachingSurface: 'ppt' }, manuscript: { sectionId: 'section', segmentIds: ['saved-id'], pptCues },
  } } as SceneOutline;
  const draft = { outline: planned, content: { elements: [content.elements.at(-1)!] }, narration: narration(spoken) };
  const options = { allowStaticComparison: true, useManuscriptCues: true };
  const result = compileConfirmedSlideActions(draft, options);
  expect(result?.issues).toEqual([]);
  expect(result?.actions.filter(action => action.type === 'speech')).toEqual([{ id: 'saved-id', type: 'speech', text: spoken }]);
  expect(result?.actions.filter(action => action.type === 'spotlight')).toEqual([
    expect.objectContaining({ selector: { rowIndex: 1 }, speechId: 'saved-id' }),
    expect.objectContaining({ selector: { rowIndex: 2 }, speechId: 'saved-id', endSpeechAnchor: { quote: '相互核对', occurrence: 0 } }),
  ]);
  expect(compileConfirmedSlideActions({ ...draft, narration: narration(spoken.replace('分别采访', '两次独立采访')) }, options)).toBeUndefined();
  expect(compileConfirmedSlideActions({ ...draft, narration: narration(spoken.repeat(2)) }, options)).toBeUndefined();
});

it('binds the saved speech to an actual text element and two native table targets on a PPT-only page', () => {
  const spoken = '先看同一把塑料尺的实验条件。再看同一篇报道。然后看独立来源。';
  const pptCues = [
    { segmentId: 'saved-id', displayQuote: '同一把塑料尺的固定实验条件', speechQuote: '先看同一把塑料尺' },
    { segmentId: 'saved-id', displayQuote: '同一篇报道的转载', speechQuote: '再看同一篇报道' },
    { segmentId: 'saved-id', displayQuote: '独立来源', speechQuote: '然后看独立来源' },
  ];
  const planned = { ...outline, teachingBrief: { manuscript: { sectionId: 'section', segmentIds: ['saved-id'], pptCues } } } as SceneOutline;
  const evidence = { ...content.elements[0]!, content: '<p>同一把塑料尺，位置和支撑固定</p>' } as PPTElement;
  const draft = { outline: planned, enableInteractiveWhiteboard: false, narration: narration(spoken), content: {
    elements: [evidence, content.elements.at(-1)!],
    manuscriptCueTargets: [
      { cueIndex: 0, elementId: evidence.id, visibleQuote: '同一把塑料尺' },
      { cueIndex: 1, elementId: 'cases', rowIndex: 1, visibleQuote: '同一篇报道' },
      { cueIndex: 2, elementId: 'cases', rowIndex: 2, columnIndex: 1, visibleQuote: '独立来源' },
    ],
  } };
  const options = { allowStaticComparison: true, useManuscriptCues: true, bindToNativeTargets: true };
  const result = compileConfirmedSlideActions(draft, options);
  expect(result?.issues).toEqual([]);
  expect(result?.actions.filter(action => action.type === 'speech')).toEqual([{ id: 'saved-id', type: 'speech', text: spoken }]);
  expect(result?.actions.filter(action => action.type === 'spotlight')).toEqual([
    expect.objectContaining({ elementId: evidence.id, speechId: 'saved-id' }),
    expect.objectContaining({ elementId: 'cases', selector: { rowIndex: 1 } }),
    expect.objectContaining({ elementId: 'cases', selector: { cellId: 'cell-2-1' } }),
  ]);
  expect(compileConfirmedSlideActions({ ...draft, enableInteractiveWhiteboard: true }, options)).toBeUndefined();
  expect(compileConfirmedSlideActions({ ...draft, content: { ...draft.content,
    manuscriptCueTargets: [{ cueIndex: 0, elementId: 'cases', rowIndex: 2, visibleQuote: '同一把塑料尺' },
      ...draft.content.manuscriptCueTargets.slice(1)],
  } }, options)).toBeUndefined();
});

const focus = (quote: string, rowIndex: number, extra = {}) => ({ speechId: 'saved-id', type: 'spotlight',
  target: { elementId: 'cases', selector: { rowIndex } }, speechAnchor: { quote, occurrence: 0 }, ...extra });

describe('image-grounded manuscript guidance', () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><rect x="10" y="20" width="60" height="40" fill="#eeeeee"/><text x="20" y="45">感知</text><rect x="130" y="20" width="60" height="40" fill="#eeeeee"/><text x="140" y="45">反馈</text></svg>';
  const picture = (source = svg): GeneratedSlideContent => ({ elements: [{ id: 'original-diagram', type: 'image',
    src: `data:image/svg+xml;base64,${Buffer.from(source).toString('base64')}`,
    left: 60, top: 110, width: 880, height: 330, fixedRatio: true, rotate: 0 }, content.elements[0]!] as PPTElement[] });

  it('sends the inspected original image once, distinguishes whole-image focus from local pointing, and keeps legacy calls unchanged', async () => {
    const text = '先看这张图。感知采集信号。然后看右边的反馈。最后回看整张图。';
    const cues = [{ speechId: 'saved-id', type: 'spotlight', target: { elementId: 'original-diagram' },
      speechAnchor: { quote: '先看这张图' } }, { speechId: 'saved-id', type: 'laser',
      target: { elementId: 'original-diagram', selector: { imageRegion: { x: 0.05, y: 0.2, width: 0.3, height: 0.4 } } },
      speechAnchor: { quote: '感知采集信号' }, endSpeechAnchor: { quote: '然后看右边的反馈' },
      waypoints: [{ elementId: 'original-diagram', selector: { imageRegion: { x: 0.65, y: 0.2, width: 0.3, height: 0.4 } },
        speechAnchor: { quote: '然后看右边的反馈' } }] }];
    const aiCall = vi.fn().mockResolvedValue(JSON.stringify({ pageId: outline.id, cues }));
    await generateManuscriptVisualActions({ outline, content: picture(), narration: narration(text),
      enableInteractiveWhiteboard: false, aiCall });
    expect(aiCall.mock.calls[0]![2]).toBeUndefined();
    expect(aiCall.mock.calls[0]![0]).not.toContain('IMAGE_GROUNDED_GUIDANCE_V1:');
    expect(JSON.parse(aiCall.mock.calls[0]![1])).not.toHaveProperty('imageAttachments');
    aiCall.mockClear();
    const result = await generateManuscriptVisualActions({ outline, content: picture(), narration: narration(text),
      imageGuidanceVersion: 'image-grounded-guidance-v1', enableInteractiveWhiteboard: false, aiCall });
    expect(aiCall).toHaveBeenCalledOnce();
    const [system, prompt, images] = aiCall.mock.calls[0]!;
    expect(system).toContain('When the teacher explains an illustration');
    expect(system).toContain('Do not substitute a nearby caption, summary, matching keyword or bottom text');
    expect(system).not.toContain('Choose a stationary laser mainly for an image');
    expect(JSON.parse(prompt).imageAttachments).toEqual([expect.objectContaining({ elementId: 'original-diagram', imageIndex: 0,
      imageRegionAvailable: true, coordinateSpace: 'visible-image-rectangle' })]);
    expect(images).toHaveLength(1);
    expect(images[0].src).toMatch(/^data:image\/png;base64,/u);
    expect(result.issues).toEqual([]);
    expect(result.actions.filter(action => action.type === 'speech')).toEqual([{ id: 'saved-id', type: 'speech', text }]);
    expect(result.actions.find(action => action.type === 'spotlight')).toMatchObject({ elementId: 'original-diagram' });
    expect(result.actions.find(action => action.type === 'laser')).toMatchObject({ elementId: 'original-diagram',
      selector: cues[1]!.target.selector, waypoints: cues[1]!.waypoints });
  });

  it('omits unverifiable image detail cues without replacing them with nearby text or failing the manuscript', async () => {
    const text = '观察图中的对象。';
    const aiCall = vi.fn().mockResolvedValue(JSON.stringify({ pageId: outline.id, cues: [{ speechId: 'saved-id', type: 'laser',
      target: { elementId: 'original-diagram', selector: { imageRegion: { x: 0.1, y: 0.2, width: 0.2, height: 0.2 } } },
      speechAnchor: { quote: '观察图中的对象' } }] }));
    const result = await generateManuscriptVisualActions({ outline, content: picture(svg.replace('</svg>', '<script>alert(1)</script></svg>')),
      narration: narration(text), imageGuidanceVersion: 'image-grounded-guidance-v1', enableInteractiveWhiteboard: false, aiCall });
    expect(aiCall).toHaveBeenCalledOnce();
    expect(result.actions.filter(action => action.type === 'laser' || action.type === 'spotlight')).toEqual([]);
    expect(result.actions.filter(action => action.type === 'speech')).toEqual([{ id: 'saved-id', type: 'speech', text }]);
    expect(result.issues).toContainEqual(expect.objectContaining({ id: expect.stringContaining('image-context-unavailable') }));
  });

  it('does not claim image inspection when the selected model ignores image parts', async () => {
    const text = '观察这张图。';
    const aiCall = vi.fn().mockResolvedValue(JSON.stringify({ pageId: outline.id, cues: [
      { speechId: 'saved-id', type: 'spotlight', target: { elementId: 'original-diagram' }, speechAnchor: { quote: '观察这张图' } },
      { speechId: 'saved-id', type: 'laser', target: { elementId: 'original-diagram',
        selector: { imageRegion: { x: 0.1, y: 0.2, width: 0.2, height: 0.2 } } }, speechAnchor: { quote: '观察这张图' } },
    ] }));
    const result = await generateManuscriptVisualActions({ outline, content: picture(), narration: narration(text),
      imageGuidanceVersion: 'image-grounded-guidance-v1', imageVisionAvailable: false, enableInteractiveWhiteboard: false, aiCall });
    expect(aiCall).toHaveBeenCalledOnce();
    expect(aiCall.mock.calls[0]![2]).toEqual([]);
    expect(JSON.parse(aiCall.mock.calls[0]![1]).imageAttachments[0]).toMatchObject({ imageRegionAvailable: false });
    expect(result.actions.filter(action => action.type === 'spotlight')).toHaveLength(1);
    expect(result.actions.filter(action => action.type === 'laser')).toEqual([]);
    expect(result.actions.filter(action => action.type === 'speech')).toEqual([{ id: 'saved-id', type: 'speech', text }]);
  });
});

describe('visual orchestration on an immutable manuscript', () => {
  it('traverses two distinct regions in one image without inventing native process edges', () => {
    const text = '观察左侧入口。然后指示右侧出口。';
    const image = { id: 'figure', type: 'image' as const, left: 50, top: 50, width: 700, height: 350,
      rotate: 0, fixedRatio: true, src: '/figure.png' };
    const selector = { imageRegion: { x: 0.1, y: 0.4, width: 0.1, height: 0.2 } };
    const visual = { speechId: 'saved-id', type: 'laser', target: { elementId: 'figure', selector },
      speechAnchor: { quote: '观察左侧入口' }, waypoints: [{ elementId: 'figure',
        selector: { imageRegion: { x: 0.7, y: 0.4, width: 0.1, height: 0.2 } },
        speechAnchor: { quote: '然后指示右侧出口' } }] };
    const run = (output: unknown) => compileManuscriptVisualActions({ outline,
      content: { elements: [...content.elements, image] }, narration: narration(text), output });
    const valid = run({ pageId: outline.id, cues: [visual] });
    expect(valid.issues).toEqual([]);
    expect(valid.actions[0]).toMatchObject({ type: 'laser', elementId: 'figure', selector,
      waypoints: visual.waypoints });
    const duplicate = run({ pageId: outline.id, cues: [{ ...visual, waypoints: [{ ...visual.waypoints[0],
      selector: { imageRegion: { height: 0.2, width: 0.1, y: 0.4, x: 0.1 } } }] }] });
    expect(duplicate.actions).toEqual([{ id: 'saved-id', type: 'speech', text }]);
    expect(duplicate.issues).toHaveLength(1);
  });

  it('keeps whole-image focus and image-detail lasers on their exact visual targets', () => {
    const text = '先观察整张图。再看左侧入口的位置。';
    const image = { id: 'figure', type: 'image' as const, left: 50, top: 50, width: 700, height: 350,
      rotate: 0, fixedRatio: true, src: '/figure.png' };
    const slide = { elements: [...content.elements, image] };
    const selector = { imageRegion: { x: 0.1, y: 0.4, width: 0.1, height: 0.2 } };
    const cues = [{ speechId: 'saved-id', type: 'spotlight', target: { elementId: 'figure' },
      speechAnchor: { quote: '先观察整张图' } },
    { speechId: 'saved-id', type: 'laser', target: { elementId: 'figure', selector },
      speechAnchor: { quote: '左侧入口的位置' } }];
    const result = compileManuscriptVisualActions({ outline, content: slide, narration: narration(text),
      output: { pageId: outline.id, cues } });
    expect(result.issues).toEqual([]);
    expect(result.actions.filter(action => action.type !== 'speech')).toEqual([
      expect.objectContaining({ type: 'spotlight', elementId: 'figure' }),
      expect.objectContaining({ type: 'laser', elementId: 'figure', selector }),
    ]);
    expect(result.actions.at(-1)).toEqual({ id: 'saved-id', type: 'speech', text });
    for (const target of [{ elementId: 'node-0', selector },
      { elementId: 'figure', selector: { imageRegion: { x: 0.9, y: 0.4, width: 0.2, height: 0.2 } } },
      { elementId: 'figure', selector: { ...selector, quote: '采集' } }]) {
      const invalid = compileManuscriptVisualActions({ outline, content: slide, narration: narration(text),
        output: { pageId: outline.id, cues: [{ ...cues[1], target }] } });
      expect(invalid.actions).toEqual([{ id: 'saved-id', type: 'speech', text }]);
      expect(invalid.issues).toHaveLength(1);
    }
  });

  it.each([
    { route: 'PPT only', enableInteractiveWhiteboard: false },
    { route: 'default' },
    { route: 'reasoning', reasoningPolicy: true },
    { route: 'demonstration', reasoningPolicy: true, demonstrationPolicy: true },
    { route: 'planned PPT', teachingAnimationPolicy: 'teaching-animation-v5' as const,
      teachingAnimationAuthoringVersion: PLANNED_FIRST_PASS_TEACHING_ANIMATION_AUTHORING_VERSION },
    { route: 'mixed animation', teachingAnimationPolicy: 'teaching-animation-v5' as const },
    { route: 'single-pass animation', teachingAnimationPolicy: 'teaching-animation-v6' as const },
  ])('opts into teacher explanation guidance without changing historical $route requests', async options => {
    const { route: _route, ...settings } = options;
    const page: SceneOutline = { ...outline, teachingBrief: { schemaVersion: 1,
      teachingPlan: { teachingSurface: options.route === 'planned PPT' ? 'ppt' : 'mixed' } } as SceneOutline['teachingBrief'] };
    const text = '文章篇数不能说明来源是否独立。';
    const aiCall = vi.fn().mockResolvedValue(JSON.stringify({ pageId: page.id, cues: [], teachingAnimations: [] }));
    for (const flag of [undefined, false, true]) await generateManuscriptVisualActions({ outline: page, content,
      narration: narration(text), ...settings, teacherExplanationGuidance: flag, aiCall, skipLocalRepair: true });
    const [historical, explicitlyHistorical, current] = aiCall.mock.calls;
    expect(explicitlyHistorical).toEqual(historical);
    expect(historical[0]).not.toContain('TEACHER_EXPLANATION_GUIDANCE_V1:');
    expect(current[0].split('\n\nTEACHER_EXPLANATION_GUIDANCE_V1:')[0]).toBe(historical[0]);
    expect(current[1]).toBe(historical[1]);
    expect(current[0]).toContain('exact saved spoken phrase, not an invented quotation copied from its label');
    expect(current[0]).toContain('endSpeechAnchor');
    expect(current[0]).toContain('never a cue for every sentence');
    expect(current[0]).toContain('Do not supply milliseconds, coordinates, guessed timing');
    expect(TEACHER_EXPLANATION_GUIDANCE_VERSION).toBe('teacher-explanation-guidance-v1');
    const progressivePage = { ...page, teachingBrief: { ...page.teachingBrief!, sectionLecturePolicy: 'progressive-explanation-v1' as const } };
    await generateManuscriptVisualActions({ outline: progressivePage, content,
      narration: narration(text), ...settings, teacherExplanationGuidance: true, aiCall, skipLocalRepair: true });
    const [progressiveSystem] = aiCall.mock.calls[3]!;
    expect(progressiveSystem).toContain('focus the actual premise, example or comparison visible at that phrase');
    expect(current[0]).not.toContain('focus the actual premise');
  });

  it('moves from case evidence to the complete definition and exact comparison rows without rewriting speech', async () => {
    const text = '两家网站都用了同一篇报道。篇数增加了，信息的出处却没增加。这里看的是信息是否各自取得。独立的关键在获取过程，而不是网页数量。再看各自去过现场的两个人。他们提供了各自取得的信息。';
    const slide: GeneratedSlideContent = { elements: [...content.elements,
      { ...content.elements[0], id: 'definition-title', content: '<p>独立来源</p>' },
      { ...content.elements[0], id: 'definition-body', content: '<p>不同来源分别直接取得的信息，不包括共享同一原始出处的转载。</p>' },
    ] as PPTElement[] };
    const cues = [
      focus('两家网站都用了同一篇报道', 1, { endSpeechAnchor: { quote: '信息的出处却没增加' } }),
      { speechId: 'saved-id', type: 'spotlight',
        target: { elementId: 'definition-title', targetElementIds: ['definition-title', 'definition-body'] },
        speechAnchor: { quote: '这里看的是信息是否各自取得' },
        endSpeechAnchor: { quote: '而不是网页数量' } },
      focus('各自去过现场的两个人', 2, { endSpeechAnchor: { quote: '各自取得的信息' } }),
    ];
    const aiCall = vi.fn(async (system, prompt) => {
      expect(system).toContain('then move to the concept or criterion');
      expect(JSON.parse(prompt).segments).toEqual([{ id: 'saved-id', text }]);
      return JSON.stringify({ pageId: outline.id, cues, segments: [{ id: 'wrong', text: '不执行的改写' }] });
    });
    const result = await generateManuscriptVisualActions({ outline, content: slide, narration: narration(text),
      teacherExplanationGuidance: true, enableInteractiveWhiteboard: false, aiCall });
    expect(aiCall).toHaveBeenCalledOnce();
    expect(result.issues).toEqual([]);
    const actions = result.actions.filter(action => action.type === 'spotlight');
    expect(actions.map(action => [action.elementId, action.selector, action.targetElementIds])).toEqual([
      ['cases', { rowIndex: 1 }, undefined],
      ['definition-title', undefined, ['definition-title', 'definition-body']],
      ['cases', { rowIndex: 2 }, undefined],
    ]);
    expect(actions.map(action => action.endSpeechAnchor?.quote)).toEqual([
      '信息的出处却没增加', '而不是网页数量', '各自取得的信息',
    ]);
    expect(result.actions.filter(action => action.type === 'speech')).toEqual([{ id: 'saved-id', type: 'speech', text }]);
    const timed = calibrateGeneratedVisualCues({ outline, elements: slide.elements,
      actions: result.actions.map(action => action.type === 'speech' ? { ...action,
        speechAlignment: { version: 'test', status: 'aligned' as const, textHash: 't', audioHash: 'a',
          spans: Array.from(text, (text, index) => ({ text, startChar: index, endChar: index + 1,
            startMs: index * 100, endMs: (index + 1) * 100 })) } } : action) });
    expect(timed.filter(action => action.type === 'spotlight').map(action => action.endSpeechOffsetMs)).toEqual(
      actions.map(action => (text.indexOf(action.endSpeechAnchor!.quote) + action.endSpeechAnchor!.quote.length) * 100),
    );
  });

  it.each([
    { target: { elementId: 'definition-not-on-slide' } },
    { target: { elementId: 'cases', selector: { cellId: 'missing-cell' } } },
    { target: { elementId: 'cases', selector: { rowIndex: 200 } } },
    { speechAnchor: { quote: '转载同一篇报道' } },
    { endSpeechAnchor: { quote: '讲稿里没有这个结论' } },
  ])('keeps healthy teacher guidance while rejecting ungrounded targets and copied labels: %j', invalid => {
    const text = '两家网站都用了同一篇报道。这不能算两份独立证据。';
    const result = compileManuscriptVisualActions({ outline, content, narration: narration(text), teacherExplanationGuidance: true,
      output: { pageId: outline.id, cues: [focus('同一篇报道', 1), focus('同一篇报道', 1, invalid)] } });
    expect(result.actions.filter(action => action.type === 'spotlight')).toHaveLength(1);
    expect(result.issues).toHaveLength(1);
    expect(result.actions.filter(action => action.type === 'speech')).toEqual([{ id: 'saved-id', type: 'speech', text }]);
  });

  it('retains a diagnosed first animation draft without buying an optional repair', async () => {
    const page: SceneOutline = { ...outline, teachingBrief: { schemaVersion: 1,
      teachingPlan: { teachingSurface: 'ppt' } } as SceneOutline['teachingBrief'] };
    const text = '先看实际依据。';
    const raw = JSON.stringify({ pageId: page.id, cues: [], teachingAnimations: [{ title: '计划外动画' }] });
    const aiCall = vi.fn().mockResolvedValue(raw), repairAiCall = vi.fn();
    const onAuthoringResponse = vi.fn(), onFirstDraft = vi.fn();
    const result = await generateManuscriptVisualActions({ outline: page, content, narration: narration(text),
      teachingAnimationPolicy: 'teaching-animation-v5', skipLocalRepair: true,
      aiCall, repairAiCall, onAuthoringResponse, onFirstDraft });
    expect(aiCall).toHaveBeenCalledOnce();
    expect(repairAiCall).not.toHaveBeenCalled();
    expect(onAuthoringResponse).toHaveBeenCalledWith(raw);
    expect(onFirstDraft).toHaveBeenCalledOnce();
    expect(result.issues.length).toBeGreaterThan(0);
    expect(result.teachingAnimationGeneration).toMatchObject({ stage: 'complete', repairStatus: 'retained' });
    expect(result.teachingAnimations).toEqual([]);
    expect(result.actions.filter(action => action.type === 'speech')).toEqual([{ id: 'saved-id', type: 'speech', text }]);
  });

  it.each([
    ['teaching-animation-v5', PLANNED_FIRST_PASS_TEACHING_ANIMATION_AUTHORING_VERSION],
    ['teaching-animation-v6', PLANNED_FIRST_PASS_TEACHING_ANIMATION_AUTHORING_VERSION],
    ['teaching-animation-v5', PLANNED_PPT_ROUTING_TEACHING_ANIMATION_AUTHORING_VERSION],
  ] as const)(
    'routes an explicitly planned PPT page to guidance only in %s with %s', async (teachingAnimationPolicy, teachingAnimationAuthoringVersion) => {
      const page: SceneOutline = { ...outline, teachingBrief: { schemaVersion: 1,
        teachingPlan: { teachingSurface: 'ppt' } } as SceneOutline['teachingBrief'] };
      const text = '两篇文章来自同一份材料，所以还需要进一步核对。';
      const source = '必须分别核对实际独立来源，转载不能算作新的独立来源。';
      const raw = JSON.stringify({ pageId: page.id, cues: [focus('来自同一份材料', 1)] });
      const saved: string[] = [];
      const aiCall = vi.fn(async (system: string, prompt: string) => {
        expect(system).toContain('PLANNED_PPT_GUIDANCE_V1:');
        expect(system).not.toContain('AUTHORED_ACTIONS_CONTRACT:');
        const request = JSON.parse(prompt);
        expect(request).toMatchObject({ pageId: page.id, planningDecision: 'ppt', pageTeachingPlan: { teachingSurface: 'ppt' },
          authoringContractRevision: teachingAnimationAuthoringVersion,
          sourceEvidence: { adoptedOriginalSources: source }, segments: [{ id: 'saved-id', text }] });
        expect(request.actualSlide.elements.map((element: { id: string }) => element.id)).toContain('cases');
        expect(request).not.toHaveProperty('renderingConstraints');
        expect(request).not.toHaveProperty('pptGuidance');
        return raw;
      });
      const repairAiCall = vi.fn(), auditAnimation = vi.fn();
      const result = await generateManuscriptVisualActions({ outline: page, content, narration: narration(text),
        teachingSourceContext: source, teachingAnimationPolicy,
        teachingAnimationAuthoringVersion,
        aiCall, repairAiCall, auditAnimation, onAuthoringResponse: async response => { saved.push(response); } });
      expect(saved).toEqual([raw]);
      expect(aiCall).toHaveBeenCalledOnce(); expect(repairAiCall).not.toHaveBeenCalled(); expect(auditAnimation).not.toHaveBeenCalled();
      expect(result.teachingAnimations).toEqual([]); expect(result.issues).toEqual([]);
      expect(result.actions).toContainEqual(expect.objectContaining({ type: 'spotlight', elementId: 'cases', selector: { rowIndex: 1 } }));
      expect(result.actions.filter(action => action.type === 'speech')).toEqual([{ id: 'saved-id', type: 'speech', text }]);
    },
  );

  it.each(['mixed', 'animation', undefined] as const)('retains animation authoring for a %s page in the new contract', async surface => {
    const page: SceneOutline = { ...outline, ...(surface ? { teachingToolPlan: [], teachingBrief: { schemaVersion: 1,
      teachingPlan: { teachingSurface: surface } } as SceneOutline['teachingBrief'] } : {}) };
    const aiCall = vi.fn(async (_system: string, _prompt: string) => JSON.stringify({ pageId: page.id, cues: [], teachingAnimations: [] }));
    await generateManuscriptVisualActions({ outline: page, content, narration: narration('先看依据。'), teachingAnimationPolicy: 'teaching-animation-v5',
      teachingAnimationAuthoringVersion: PLANNED_FIRST_PASS_TEACHING_ANIMATION_AUTHORING_VERSION, aiCall });
    expect(aiCall.mock.calls[0][0]).toContain('PLANNED_FIRST_PASS_ANIMATION_V1:');
    expect(aiCall.mock.calls[0][0]).not.toContain('PLANNED_PPT_GUIDANCE_V1:');
  });

  it('keeps the saved v5 animation author request intact under the safe PPT routing version', async () => {
    const page: SceneOutline = { ...outline, teachingBrief: { schemaVersion: 1,
      teachingPlan: { teachingSurface: 'mixed' } } as SceneOutline['teachingBrief'] };
    const aiCall = vi.fn().mockResolvedValue(JSON.stringify({ pageId: page.id, cues: [], teachingAnimations: [] }));
    for (const teachingAnimationAuthoringVersion of [undefined, PLANNED_PPT_ROUTING_TEACHING_ANIMATION_AUTHORING_VERSION])
      await generateManuscriptVisualActions({ outline: page, content, narration: narration('先看依据。'),
        teachingAnimationPolicy: 'teaching-animation-v5', teachingAnimationAuthoringVersion, aiCall });
    expect(aiCall.mock.calls[0]).toEqual(aiCall.mock.calls[1]);
    expect(aiCall.mock.calls[1][0]).not.toContain('PLANNED_FIRST_PASS_ANIMATION_V1:');
  });

  it('retains required-tool diagnostics when an adopted PPT plan contradicts a required animation', async () => {
    const page: SceneOutline = { ...outline, teachingToolPlan: [{ id: 'required-board', tool: 'whiteboard', trigger: '核对时',
      purpose: '解释独立来源', content: ['来源'], required: true }], teachingBrief: { schemaVersion: 1,
      teachingPlan: { teachingSurface: 'ppt' } } as SceneOutline['teachingBrief'] };
    const aiCall = vi.fn().mockResolvedValue(JSON.stringify({ pageId: page.id, cues: [] }));
    const result = await generateManuscriptVisualActions({ outline: page, content, narration: narration('先看依据。'),
      teachingAnimationPolicy: 'teaching-animation-v5',
      teachingAnimationAuthoringVersion: PLANNED_FIRST_PASS_TEACHING_ANIMATION_AUTHORING_VERSION, aiCall });
    expect(result.teachingToolPlan).toEqual(page.teachingToolPlan);
    expect(result.issues.some(issue => issue.id === 'page:teaching-animation-plan:required-board')).toBe(true);
    expect(result.teachingAnimations).toEqual([]);
  });

  it('does not reinterpret an old PPT job as the new authoring contract', async () => {
    const page: SceneOutline = { ...outline, teachingBrief: { schemaVersion: 1,
      teachingPlan: { teachingSurface: 'ppt' } } as SceneOutline['teachingBrief'] };
    const aiCall = vi.fn().mockResolvedValue(JSON.stringify({ pageId: page.id, cues: [], teachingAnimations: [] }));
    await generateManuscriptVisualActions({ outline: page, content, narration: narration('先看依据。'), teachingAnimationPolicy: 'teaching-animation-v5', aiCall });
    expect(aiCall.mock.calls[0][0]).toContain('RESILIENT_TEACHING_ANIMATION_V5:');
    expect(aiCall.mock.calls[0][0]).not.toContain('PLANNED_');
    expect(JSON.parse(aiCall.mock.calls[0][1])).not.toHaveProperty('authoringContractRevision');
  });

  it('keeps the historical boolean animation alias identical to the original v1 request', async () => {
    const aiCall = vi.fn().mockResolvedValue(JSON.stringify({ pageId: outline.id, cues: [], teachingAnimations: [] }));
    for (const teachingAnimationPolicy of [true, 'teaching-animation-v1'] as const)
      await generateManuscriptVisualActions({ outline, content, narration: narration('先看依据。'), teachingAnimationPolicy, aiCall });
    expect(aiCall.mock.calls[0]).toEqual(aiCall.mock.calls[1]);
    expect(JSON.parse(aiCall.mock.calls[0][1])).not.toHaveProperty('renderingConstraints');
  });

  it('saves malformed PPT guidance before rejecting it without purchasing another response', async () => {
    const raw = '{"pageId":"page","cues":';
    const page: SceneOutline = { ...outline, teachingToolPlan: [] };
    const onAuthoringResponse = vi.fn(async () => undefined), repairAiCall = vi.fn(), auditAnimation = vi.fn();
    const aiCall = vi.fn().mockResolvedValue(raw);
    await expect(generateManuscriptVisualActions({ outline: page, content, narration: narration('先看依据。'),
      teachingAnimationPolicy: 'teaching-animation-v5',
      teachingAnimationAuthoringVersion: PLANNED_FIRST_PASS_TEACHING_ANIMATION_AUTHORING_VERSION,
      aiCall, repairAiCall, auditAnimation, onAuthoringResponse })).rejects.toThrow();
    expect(onAuthoringResponse).toHaveBeenCalledWith(raw); expect(aiCall).toHaveBeenCalledOnce();
    expect(repairAiCall).not.toHaveBeenCalled(); expect(auditAnimation).not.toHaveBeenCalled();
  });

  it('authors the whole animation page without a second PPT and rejects slide cues on that surface', async () => {
    const page: SceneOutline = { ...outline, teachingToolPlan: [], teachingBrief: { schemaVersion: 1,
      teachingPlan: { teachingSurface: 'animation' } } as SceneOutline['teachingBrief'] };
    const speech = narration('两篇文章来自同一份材料，所以还需要进一步核对。');
    const output = { pageId: page.id, cues: [focus('来自同一份材料', 1)], teachingAnimations: [] };
    const aiCall = vi.fn(async (_system: string, _prompt: string) => JSON.stringify(output));
    const result = await generateManuscriptVisualActions({ outline: page, content: { elements: [] }, narration: speech,
      teachingAnimationPolicy: 'teaching-animation-v5', aiCall });
    expect(aiCall.mock.calls[0]![0]).toContain('ANIMATION_ONLY_TEACHING_PAGE');
    expect(JSON.parse(aiCall.mock.calls[0]![1])).toMatchObject({ teachingSurface: 'animation', planningDecision: 'animation' });
    expect(JSON.parse(aiCall.mock.calls[0]![1])).not.toHaveProperty('pptGuidance');
    expect(result.actions.some((action) => action.type === 'spotlight' || action.type === 'laser')).toBe(false);
    expect(result.actions.filter((action) => action.type === 'speech')).toEqual([{ id: 'saved-id', type: 'speech', text: speech.segments[0]!.text }]);
  });
  it.each(['teaching-animation-v1', 'teaching-animation-v2', 'teaching-animation-v3',
    'teaching-animation-v4', 'teaching-animation-v5', 'teaching-animation-v6'] as const)(
    'authors useful PPT cues alongside %s in the same model call', async (teachingAnimationPolicy) => {
      const page: SceneOutline = { ...outline, teachingBrief: { schemaVersion: 1,
        teachingPlan: { teachingSurface: 'mixed' } } as SceneOutline['teachingBrief'] };
      const text = '两篇文章来自同一份材料，所以还需要进一步核对。';
      const cue = focus('来自同一份材料', 1);
      const aiCall = vi.fn(async (_system: string, prompt: string) => {
        const request = JSON.parse(prompt);
        expect(request.pptGuidance).toMatchObject({ policy: 'ppt-guidance-with-animation-v1' });
        expect(request.pptGuidance.task).toContain('SAME response');
        expect(request.pptGuidance.coverage).toContain('does NOT execute a spotlight or laser');
        expect(request.pptGuidance.rules.join('\n')).toContain('target.targetElementIds');
        expect(request.pptGuidance.rules.join('\n')).toContain('actualSlide.elements');
        expect(request.pptGuidance.output).toContain('no cue quota');
        expect(request.segments).toEqual([{ id: 'saved-id', text }]);
        return JSON.stringify({ pageId: page.id, cues: [cue], teachingAnimations: [] });
      });
      const repairAiCall = vi.fn();
      const result = await generateManuscriptVisualActions({ outline: page, content, narration: narration(text),
        teachingAnimationPolicy, aiCall, repairAiCall });
      expect(aiCall).toHaveBeenCalledOnce();
      expect(repairAiCall).not.toHaveBeenCalled();
      expect(result.actions).toContainEqual(expect.objectContaining({ type: 'spotlight', elementId: 'cases',
        selector: { rowIndex: 1 }, speechAnchor: { quote: '来自同一份材料', occurrence: 0 } }));
      expect(result.actions.filter((action) => action.type === 'speech')).toEqual([{ id: 'saved-id', type: 'speech', text }]);
    },
  );
  it('disables independent and legacy boards while retaining grounded PPT cues and exact speech', async () => {
    const text = '两篇文章来自同一份材料，所以还需要进一步核对。';
    const configured: SceneOutline = { ...outline, teachingToolPlan: [{ id: 'required-board', tool: 'whiteboard',
      trigger: '核对时', purpose: '演示核对', content: ['来源'], required: true }] };
    const output = { pageId: outline.id, cues: [focus('来自同一份材料', 1)],
      whiteboards: [{ title: '应忽略的板书', steps: [{ content: '来源', speechId: 'saved-id',
        speechAnchor: { quote: '来自同一份材料' } }], exit: { speechId: 'saved-id', speechAnchor: { quote: '进一步核对' } } }],
      teachingAnimations: [{ invalid: 'ignored without compilation' }] };
    const aiCall = vi.fn(async (_system: string, _prompt: string) => JSON.stringify(output));
    const repairAiCall = vi.fn();
    const auditAnimation = vi.fn();
    const result = await generateManuscriptVisualActions({ outline: configured, content, narration: narration(text),
      enableInteractiveWhiteboard: false, teachingAnimationPolicy: 'teaching-animation-v5', reasoningPolicy: true,
      aiCall, repairAiCall, auditAnimation });
    expect(aiCall).toHaveBeenCalledTimes(1);
    expect(aiCall.mock.calls[0]?.[0]).toContain('Interactive whiteboard generation is disabled');
    expect(repairAiCall).not.toHaveBeenCalled();
    expect(auditAnimation).not.toHaveBeenCalled();
    expect(result.actions.some((action) => action.type.startsWith('wb_'))).toBe(false);
    expect(result.actions).toContainEqual(expect.objectContaining({ type: 'spotlight', elementId: 'cases' }));
    expect(result.actions.filter((action) => action.type === 'speech')).toEqual([{ id: 'saved-id', type: 'speech', text }]);
    expect(result.teachingToolPlan ?? []).toEqual([]);
    expect(result).not.toHaveProperty('teachingAnimations');
    expect(result.issues).toEqual([]);
  });
  it('frames the complete China–capital–Beijing relationship instead of its repeated heading', () => {
    const text = '中国的首都是北京，我们把这条事实看成两个实体和一条关系。';
    const targets: GeneratedSlideContent = { elements: [
      ...['事实①：中国首都北京', '中国', '北京'].map((value, index) => ({
        ...content.elements[0], id: ['fact-heading', 'china', 'beijing'][index],
        content: `<p>${value}</p>`,
      })),
      { id: 'capital-link', type: 'line', left: 320, top: 200, width: 200,
        start: [0, 0], end: [200, 0], style: 'solid', color: '#111111', points: ['', 'arrow'] },
    ] as PPTElement[] };
    const result = compileManuscriptVisualActions({ outline, content: targets, narration: narration(text),
      output: { pageId: outline.id, cues: [{ speechId: 'saved-id', type: 'spotlight',
        target: { elementId: 'fact-heading', targetElementIds: ['china', 'capital-link', 'beijing'] },
        speechAnchor: { quote: '中国的首都是北京' } }] } });
    expect(result.issues).toEqual([]);
    expect(result.actions[0]).toMatchObject({ type: 'spotlight', elementId: 'china',
      targetElementIds: ['china', 'capital-link', 'beijing'], speechAnchor: { quote: '中国的首都是北京', occurrence: 0 } });
    const calibrated = calibrateGeneratedVisualCues({ outline, elements: targets.elements, actions: result.actions });
    expect(calibrated.find((action) => action.type === 'spotlight')).toMatchObject({
      elementId: 'china', targetElementIds: ['china', 'capital-link', 'beijing'],
    });
    const missing = calibrateGeneratedVisualCues({ outline,
      elements: targets.elements.filter((element) => element.id !== 'capital-link'), actions: result.actions });
    expect(missing.filter((action) => action.type === 'spotlight')).toEqual([]);
    expect(missing.find((action) => action.type === 'speech')).toEqual({ id: 'saved-id', type: 'speech', text });
  });

  it.each([
    { target: { targetElementIds: ['node-0'] } },
    { target: { targetElementIds: ['node-0', 'node-0'] } },
    { target: { targetElementIds: ['node-0', 'missing'] } },
    { target: { targetElementIds: ['node-0', 'node-1'], selector: { quote: '采集' } } },
    { type: 'laser', target: { targetElementIds: ['node-0', 'node-1'] } },
  ])('omits an invalid whole-block cue without reducing it to one element: %j', (invalid) => {
    const text = '先理解这个整体。';
    const result = compile(text, [{ speechId: 'saved-id', type: 'spotlight',
      speechAnchor: { quote: '理解这个整体' }, ...invalid }]);
    expect(result.actions).toEqual([{ id: 'saved-id', type: 'speech', text }]);
    expect(result.issues).toHaveLength(1);
  });

  it('points to differently worded visible evidence while preserving every speech character and ID', () => {
    const text = '两篇文章来自同一份材料，所以还需要进一步核对。保留  空格和“引号”。';
    const result = compile(text, [focus('来自同一份材料', 1)]);
    expect(result.issues).toEqual([]);
    expect(result.actions).toContainEqual(expect.objectContaining({ type: 'spotlight', elementId: 'cases', selector: { rowIndex: 1 } }));
    expect(result.actions.filter((action) => action.type === 'speech')).toEqual([{ id: 'saved-id', type: 'speech', text }]);
  });

  it('switches rows, returns for a correction and holds the spotlight across sentences', () => {
    const text = '两家网站转发同一篇文章。它们仍然共享一个来源。再看分别访问现场的人。回到转发这个例子，并不是文章越多越可靠。';
    const result = compile(text, [focus('两家网站转发', 1, { endSpeechAnchor: { quote: '共享一个来源', occurrence: 0 } }),
      focus('分别访问现场的人', 2), focus('回到转发这个例子', 1)]);
    expect(result.issues).toEqual([]);
    expect(result.actions.filter((action) => action.type === 'spotlight').map((action) => action.selector)).toEqual([
      { rowIndex: 1 }, { rowIndex: 2 }, { rowIndex: 1 },
    ]);
    expect(result.actions[0]).toMatchObject({ endSpeechAnchor: { quote: '共享一个来源', occurrence: 0 } });
  });

  it('retains an explicit repeated-phrase occurrence', () => {
    const result = compile('先核对来源。现在比较另一种情况，再核对来源。', [focus('核对来源', 2,
      { speechAnchor: { quote: '核对来源', occurrence: 1 } })]);
    expect(result.issues).toEqual([]);
    expect(result.actions[0]).toMatchObject({ speechAnchor: { quote: '核对来源', occurrence: 1 } });
  });

  it('compiles a three-node path and a return to an earlier node using verified audio timing', () => {
    const text = '先把材料找齐。接着查明它们的出处。然后决定是否支持判断。不足时回到收集环节。';
    const result = compile(text, [{ speechId: 'saved-id', type: 'laser', target: { elementId: 'node-0' },
      speechAnchor: { quote: '先把材料找齐', occurrence: 0 }, waypoints: [
        { elementId: 'node-1', speechAnchor: { quote: '查明它们的出处', occurrence: 0 } },
        { elementId: 'node-2', speechAnchor: { quote: '决定是否支持判断', occurrence: 0 } },
        { elementId: 'node-0', speechAnchor: { quote: '回到收集环节', occurrence: 0 } },
      ] }]);
    expect(result.issues).toEqual([]);
    const timed = result.actions.map((action) => action.type === 'speech' ? { ...action,
      audioDurationSec: text.length / 10, speechAlignment: { version: 'test-v1', status: 'aligned' as const,
        textHash: 'test', audioHash: 'test', spans: Array.from(text, (character, index) => ({
          text: character, startChar: index, endChar: index + 1, startMs: index * 100, endMs: (index + 1) * 100,
        })) } } : action);
    const calibrated = calibrateGeneratedVisualCues({ outline, elements: content.elements, actions: timed });
    const laser = calibrated.find((action) => action.type === 'laser');
    expect(laser?.waypoints?.map((waypoint) => waypoint.elementId)).toEqual(['node-1', 'node-2', 'node-0']);
    expect(laser?.waypoints?.map((waypoint) => waypoint.speechOffsetMs)).toEqual([
      text.indexOf('查明它们的出处') * 100, text.indexOf('决定是否支持判断') * 100, text.indexOf('回到收集环节') * 100,
    ]);
  });

  it.each([
    { target: { elementId: 'missing' } },
    { target: { elementId: 'cases', selector: { rowIndex: 20 } } },
    { target: { elementId: 'cases', selector: { rowIndex: -1 } } },
    { speechAnchor: { quote: '不在讲稿中的话', occurrence: 0 } },
    { speechAnchor: { quote: '两篇文章', occurrence: 3 } },
    { endSpeechAnchor: { quote: '不存在的结尾' } },
    { speechId: 'unknown-speech' },
  ])('reports an invalid optional cue and retains valid guidance and speech: %j', (invalid) => {
    const text = '两篇文章来自同一篇报道。';
    const result = compile(text, [focus('两篇文章', 1), focus('两篇文章', 1, invalid)]);
    expect(result.actions.filter((action) => action.type === 'spotlight')).toHaveLength(1);
    expect(result.actions.filter((action) => action.type === 'speech')).toEqual([{ id: 'saved-id', type: 'speech', text }]);
    expect(result.issues).toHaveLength(1);
  });

  it.each([
    { waypoints: [{ elementId: 'node-1' }, { elementId: 'node-2', speechAnchor: { quote: '最后', occurrence: 0 } }] },
    { waypoints: [{ elementId: 'node-1', speechAnchor: { quote: '最后', occurrence: 0 } }, { elementId: 'node-2', speechAnchor: { quote: '接着', occurrence: 0 } }] },
  ])('rejects an invalid path without inventing or dropping nodes', ({ waypoints }) => {
    const result = compile('首先。接着。最后。', [{ speechId: 'saved-id', type: 'laser', target: { elementId: 'node-0' },
      speechAnchor: { quote: '首先', occurrence: 0 }, waypoints }]);
    expect(result.actions).toEqual([{ id: 'saved-id', type: 'speech', text: '首先。接着。最后。' }]);
    expect(result.issues).toHaveLength(1);
  });

  it('passes the actual table rows and unchanged manuscript to action authoring', async () => {
    const aiCall = vi.fn(async (_system, prompt) => {
      const request = JSON.parse(prompt);
      expect(request.actualSlide.elements.find((element: { id: string }) => element.id === 'cases').table.rows[1])
        .toMatchObject({ rowIndex: 1, cells: [{ cellId: 'cell-1-0', text: '转载同一篇报道' }, { cellId: 'cell-1-1', text: '一个来源' }] });
      return JSON.stringify({ pageId: outline.id, cues: [focus('需要核对', 1)], segments: [{ id: 'rewritten', text: '不得执行的改写' }] });
    });
    const result = await generateManuscriptVisualActions({ outline, content, narration: narration('这还需要核对。'), aiCall });
    expect(aiCall).toHaveBeenCalledOnce();
    expect(aiCall.mock.calls[0][0]).toContain('frame the complete statement or content block');
    expect(aiCall.mock.calls[0][0]).toContain('use selector.quote only when that exact word or phrase is itself the teaching target');
    expect(aiCall.mock.calls[0][0]).toContain('all involved nodes and the relation elements');
    expect(aiCall.mock.calls[0][0]).toContain('A short repeated heading does not replace the facts beneath it');
    expect(result.actions.at(-1)).toEqual({ id: 'saved-id', type: 'speech', text: '这还需要核对。' });
  });

  it('allows no cues when useful and keeps a silent observation page free of authoring requests', async () => {
    expect(compile('不依赖屏幕的过渡。', []).issues).toEqual([]);
    const aiCall = vi.fn();
    const result = await generateManuscriptVisualActions({ outline, content, narration: { pageId: outline.id, segments: [] }, aiCall });
    expect(aiCall).not.toHaveBeenCalled();
    expect(result.actions).toEqual([]);
  });

  it('treats malformed, empty or mismatched responses and transport failures as technical errors', async () => {
    for (const output of [{ pageId: 'wrong', cues: [] }, {}, '']) {
      const aiCall = vi.fn().mockResolvedValue(JSON.stringify(output));
      await expect(generateManuscriptVisualActions({ outline, content, narration: narration('讲稿。'), aiCall })).rejects.toThrow();
    }
    const failure = new Error('provider unavailable');
    await expect(generateManuscriptVisualActions({ outline, content, narration: narration('讲稿。'),
      aiCall: vi.fn().mockRejectedValue(failure) })).rejects.toBe(failure);
  });
});

describe('progressive whiteboard orchestration on the saved manuscript', () => {
  const step = (content: string, quote: string, title?: string) => ({ content,
    ...(title ? { title } : {}), speechId: 'saved-id', speechAnchor: { quote, occurrence: 0 } });
  const exit = (quote: string) => ({ speechId: 'saved-id', speechAnchor: { quote, occurrence: 0 } });
  const board = (steps: ReturnType<typeof step>[], extra = {}) => ({ title: '前期分析', steps,
    exit: exit('返回流程'), ...extra });
  const run = (text: string, whiteboards: unknown, configuredOutline = outline, cues: unknown[] = []) =>
    compileManuscriptVisualActions({ outline: configuredOutline, content, narration: narration(text),
      output: { pageId: outline.id, cues, whiteboards } });

  it('shows one anchored point at a time and moves emphasis while preserving all speech', () => {
    const text = '先看学习者，关注兴趣和已有知识。再看内容，选择适合活动的概念。随后分析目标。返回流程。';
    const saved = narration(text);
    const result = compileManuscriptVisualActions({ outline, content, narration: saved,
      output: { pageId: outline.id, cues: [], whiteboards: [board([
        step('兴趣／已有知识／身体学习能力', '先看学习者', '学习者分析'),
        step('适合具身活动的概念与技能', '再看内容', '教学内容分析'),
        step('可操作目标与设计评价标准', '随后分析目标', '教学目标分析'),
      ])] } });
    expect(result.issues).toEqual([]);
    expect(result.actions.filter((action) => action.type === 'speech')).toEqual([{ id: 'saved-id', type: 'speech', text }]);
    expect(saved).toEqual(narration(text));
    const whiteboard = result.actions.filter((action) => action.type.startsWith('wb_'));
    expect(whiteboard.slice(0, 4).map((action) => action.type)).toEqual(['wb_open', 'wb_clear', 'wb_draw_text', 'wb_draw_text']);
    expect(whiteboard.slice(0, 5)).toEqual(whiteboard.slice(0, 5).map((action) => expect.objectContaining({
      ...action, speechId: 'saved-id', speechAnchor: { quote: '先看学习者', occurrence: 0 },
    })));
    const body = whiteboard.filter((action): action is WbDrawTextAction => action.type === 'wb_draw_text' && action.fontSize === 24);
    expect(body.map((action) => action.color)).toEqual(['#1d4ed8', '#1e293b', '#1d4ed8', '#1e293b', '#1d4ed8']);
    expect(body[1]).toMatchObject({ elementId: body[0].elementId, speechAnchor: { quote: '再看内容', occurrence: 0 } });
    expect(whiteboard.at(-1)).toMatchObject({ type: 'wb_close', speechAnchor: { quote: '返回流程', occurrence: 0 } });
    expect(result.teachingToolPlan?.[0].whiteboard?.steps).toHaveLength(3);
    expect(auditWhiteboardLayout(result.actions)).toEqual([]);
  });

  it('does not repeat a subsection label and uses stable host IDs across compilation', () => {
    const text = '身体结合体验。环境需要场所。环境需要合作。交互设置任务。返回流程。';
    const groups = [board([step('关键概念与身体体验结合', '身体', '身体'),
      step('物理环境：活动场所与材料', '环境需要场所', '环境'),
      step('社会环境：合作与支持', '环境需要合作', '环境'),
      step('任务：有意义的问题与活动', '交互', '交互')])];
    const first = run(text, groups);
    const second = run(text, groups);
    expect(first.actions).toEqual(second.actions);
    expect(first.actions.every((action) => !action.id.startsWith('planned-note-'))).toBe(true);
    const environmentLabels = first.actions.filter((action) => action.type === 'wb_draw_text' && action.content === '<p>环境</p>');
    // A continuation board may repeat the current subsection heading.
    const pages = first.actions.filter((action) => action.type === 'wb_clear').length;
    expect(environmentLabels.length).toBeLessThanOrEqual(pages);
    expect(auditWhiteboardLayout(first.actions)).toEqual([]);
  });

  it('clears full boards at the next spoken anchor without shrinking or dropping notes', () => {
    const text = Array.from({ length: 12 }, (_, index) => `讲要点${index + 1}。`).join('') + '返回流程。';
    const steps = Array.from({ length: 12 }, (_, index) => step(`第${index + 1}项：必须保留的事实与必要条件`, `要点${index + 1}。`, '完整要点'));
    const result = run(text, [board(steps)]);
    expect(result.issues).toEqual([]);
    expect(result.actions.filter((action) => action.type === 'wb_clear').length).toBeGreaterThan(1);
    for (const planned of steps) expect(result.actions).toContainEqual(expect.objectContaining({ type: 'wb_draw_text',
      content: `<p>${planned.content}</p>`, speechAnchor: planned.speechAnchor, fontSize: 24 }));
    expect(result.actions.filter((action) => action.type === 'wb_draw_text').every((action) => action.fontSize! >= 24)).toBe(true);
    expect(auditWhiteboardLayout(result.actions)).toEqual([]);
    expect(auditWhiteboardLayout(normalizeWhiteboardActionLayout(result.actions))).toEqual([]);
    expect(result.teachingToolPlan?.[0].whiteboard?.steps).toHaveLength(12);
  });

  it('starts a fitting subsection on a new board instead of clearing at its last note', () => {
    const text = '兴趣。已有知识。身体学习。内容。目标。标准。返回流程。';
    const steps = [step('人工智能领域的兴趣', '兴趣', '学习者分析'),
      step('已有知识', '已有知识'), step('通过身体动作学习的能力', '身体学习'),
      step('适合具身活动的概念与技能', '内容', '教学内容分析'),
      step('结合学习者与内容，形成可操作目标', '目标', '教学目标分析'),
      step('为活动设计和评价设定标准', '标准')];
    const result = run(text, [board(steps)]);
    const clears = result.actions.filter((action) => action.type === 'wb_clear');
    expect(clears.map((action) => action.speechAnchor?.quote)).toEqual(['兴趣', '目标']);
    expect(result.issues).toEqual([]);
    for (const planned of steps) expect(result.actions).toContainEqual(expect.objectContaining({ type: 'wb_draw_text',
      content: `<p>${planned.content}</p>`, speechAnchor: planned.speechAnchor, fontSize: 24 }));
    expect(result.teachingToolPlan?.[0].whiteboard?.steps).toEqual(steps);
    expect(auditWhiteboardLayout(normalizeWhiteboardActionLayout(result.actions))).toEqual([]);
  });

  it('reserves enough room for all four interaction notes before revealing the first one', () => {
    const text = '身体。案例。环境。目标。任务。策略。共同体。返回流程。';
    const steps = [step('关键概念与身体体验结合', '身体', '身体'),
      step('分类游戏：通过身体参与分类，体验机器学习算法工作原理并理解模式识别', '案例'),
      step('物理环境／社会环境／规范环境', '环境', '环境'),
      step('目标：具体、可达成', '目标', '交互'), step('任务：围绕内容，激发兴趣', '任务'),
      step('策略：综合方法、工具和身体动作', '策略'), step('共同体：按兴趣、能力和需求分组', '共同体')];
    const result = run(text, [board(steps, { title: '核心要素设计' })]);
    expect(result.actions.filter((action) => action.type === 'wb_clear').map((action) => action.speechAnchor?.quote))
      .toEqual(['身体', '目标']);
    const interactionStart = result.actions.findIndex((action) => action.type === 'wb_draw_text' && action.content === '<p>交互</p>');
    expect(result.actions.slice(interactionStart).filter((action) => action.type === 'wb_clear')).toEqual([]);
    expect(result.issues).toEqual([]);
    for (const planned of steps) expect(result.actions).toContainEqual(expect.objectContaining({ type: 'wb_draw_text',
      content: `<p>${planned.content}</p>`, speechAnchor: planned.speechAnchor, fontSize: 24 }));
    expect(result.teachingToolPlan?.[0].whiteboard?.steps).toEqual(steps);
    expect(auditWhiteboardLayout(normalizeWhiteboardActionLayout(result.actions))).toEqual([]);
  });

  it('returns to PPT before its process cue at the same spoken anchor', () => {
    const text = '先分析学习者。再分析内容。返回流程，采集后核验。接着判断。';
    const result = run(text, [board([step('兴趣和已有知识', '先分析'), step('活动适用内容', '再分析')])], outline, [
      { speechId: 'saved-id', type: 'laser', target: { elementId: 'node-0' }, speechAnchor: { quote: '返回流程', occurrence: 0 } },
    ]);
    expect(result.issues).toEqual([]);
    const closeIndex = result.actions.findIndex((action) => action.type === 'wb_close');
    expect(result.actions[closeIndex + 1]).toMatchObject({ type: 'laser', elementId: 'node-0' });
  });

  it('keeps explicit repeated-phrase occurrences and steps across saved speech segments', () => {
    const saved: NarrationModuleOutput = { pageId: outline.id, segments: [
      { id: 'a', pageId: outline.id, semanticIds: [], text: '先看环境。环境分为三类。' },
      { id: 'b', pageId: outline.id, semanticIds: [], text: '现在讨论规范，最后返回PPT。' },
    ] };
    const result = compileManuscriptVisualActions({ outline, content, narration: saved, output: { pageId: outline.id, cues: [],
      whiteboards: [{ title: '环境', steps: [
        { content: '物理／社会／规范', speechId: 'a', speechAnchor: { quote: '环境', occurrence: 1 } },
        { content: '规范：共同规则与支持', speechId: 'b', speechAnchor: { quote: '现在讨论规范' } },
      ], exit: { speechId: 'b', speechAnchor: { quote: '最后返回PPT' } } }] } });
    expect(result.issues).toEqual([]);
    expect(result.actions.find((action) => action.type === 'wb_open')).toMatchObject({ speechId: 'a', speechAnchor: { quote: '环境', occurrence: 1 } });
    expect(result.actions.filter((action) => action.type === 'speech').map((action) => ({ id: action.id, text: action.text })))
      .toEqual(saved.segments.map(({ id, text }) => ({ id, text })));
    expect(result.actions.find((action) => action.type === 'wb_close')).toMatchObject({ speechId: 'b' });
  });

  it('records invalid anchors and excessive capacity while retaining valid groups and complete required facts', () => {
    const text = '先分析学习者。再分析内容。返回流程。';
    const tooLong = '完整事实与必要条件'.repeat(100);
    const result = run(text, [board([step('兴趣和已有知识', '先分析'), step('必须核对的遗漏项', '不存在的讲词'),
      step(tooLong, '再分析')])]);
    expect(result.issues.length).toBeGreaterThanOrEqual(2);
    expect(result.issues.every((issue) => issue.severity === 'warning')).toBe(true);
    expect(result.actions).toContainEqual(expect.objectContaining({ type: 'wb_draw_text', content: '<p>兴趣和已有知识</p>' }));
    expect(result.actions.at(-1)).toEqual({ id: 'saved-id', type: 'speech', text });
    expect(result.teachingToolPlan?.[0].content).toContain(tooLong);
    expect(result.teachingToolPlan?.[0].whiteboard?.steps).toContainEqual(expect.objectContaining({ content: tooLong }));
    expect(auditWhiteboardLayout(result.actions)).toEqual([]);
  });

  it.each([
    { title: '', steps: [step('要点', '先分析')], exit: exit('返回流程') },
    { title: '分析', steps: [step('要点', '先分析')], exit: exit('不存在的结束') },
    { title: '分析', steps: [step('要点', '返回流程')], exit: exit('先分析') },
  ])('keeps speech playable when an optional board has invalid content or timing: %j', (invalid) => {
    const text = '先分析学习者。返回流程。';
    const result = run(text, [invalid]);
    expect(result.actions).toEqual([{ id: 'saved-id', type: 'speech', text }]);
    expect(result.issues.length).toBeGreaterThan(0);
    expect(result.issues.every((issue) => issue.severity === 'warning')).toBe(true);
  });

  it('diagnoses an omitted required group even when another whiteboard group is present', () => {
    const configured: SceneOutline = { ...outline, teachingToolPlan: [
      { id: 'learner-plan', tool: 'whiteboard', trigger: '先分析', purpose: '分析学习者', content: ['兴趣和已有知识'], required: true },
      { id: 'evaluation-plan', tool: 'whiteboard', trigger: '最后评价', purpose: '完整评价维度', content: ['形成性与总结性评价'], required: true },
      { id: 'ppt-flow', tool: 'laser-pointer', trigger: '返回流程', purpose: '指示实际顺序', content: ['采集→核验→判断'] },
    ] };
    const result = run('先分析学习者。返回流程。最后评价。', [board([step('兴趣和已有知识', '先分析')], { planId: 'learner-plan' })], configured);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0].message).toContain('完整评价维度');
    expect(result.teachingToolPlan).toContainEqual(configured.teachingToolPlan![1]);
    expect(result.teachingToolPlan).toContainEqual(configured.teachingToolPlan![2]);
    expect(result.teachingToolPlan?.find((plan) => plan.id === 'learner-plan')?.whiteboard?.steps).toHaveLength(1);
  });

  it('keeps an accepted step contract when a later response omits one of its points', () => {
    const expected = board([step('兴趣和已有知识', '先分析'), step('评价标准', '再分析')]);
    const configured: SceneOutline = { ...outline, teachingToolPlan: [{ id: 'accepted-plan', tool: 'whiteboard',
      trigger: '先分析', purpose: '完整分析', content: ['兴趣和已有知识', '评价标准'], whiteboard: expected, required: true }] };
    const result = run('先分析学习者。再分析目标。返回流程。', [board([step('兴趣和已有知识', '先分析')], { planId: 'accepted-plan' })], configured);
    expect(result.teachingToolPlan?.[0].whiteboard?.steps).toEqual(expected.steps);
    expect(result.issues).toContainEqual(expect.objectContaining({ severity: 'warning', message: expect.stringContaining('评价标准') }));
    expect(result.actions.at(-1)).toMatchObject({ type: 'speech', text: '先分析学习者。再分析目标。返回流程。' });
  });

  it('diagnoses a missing original semantic item when creating its first step contract', () => {
    const configured: SceneOutline = { ...outline, teachingToolPlan: [{ id: 'first-plan', tool: 'whiteboard',
      trigger: '先分析', purpose: '完整分析', content: ['兴趣和已有知识', '评价标准'], required: true }] };
    const result = run('先分析学习者。再分析目标。返回流程。',
      [board([step('兴趣和已有知识', '先分析')], { planId: 'first-plan' })], configured);
    expect(result.teachingToolPlan?.[0].content).toEqual(['兴趣和已有知识', '评价标准']);
    expect(result.issues).toContainEqual(expect.objectContaining({ severity: 'warning', message: expect.stringContaining('原计划要点“评价标准”') }));
    expect(result.actions.at(-1)).toMatchObject({ type: 'speech', text: '先分析学习者。再分析目标。返回流程。' });
    const complete = run('先分析学习者。再分析目标。返回流程。',
      [board([step('兴趣和已有知识', '先分析'), step('评价标准', '再分析')], { planId: 'first-plan' })], configured);
    expect(complete.issues).toEqual([]);
  });

  it('does not accept moving a saved repeated anchor to its earlier occurrence', () => {
    const first = { ...step('兴趣和已有知识', '开始分析'), speechAnchor: { quote: '开始分析', occurrence: 0 } };
    const second = { ...step('评价标准', '开始分析'), speechAnchor: { quote: '开始分析', occurrence: 1 } };
    const expected = board([first, second]);
    const configured: SceneOutline = { ...outline, teachingToolPlan: [{ id: 'accepted-repeat', tool: 'whiteboard',
      trigger: '开始分析', purpose: '两项分析', content: ['兴趣和已有知识', '评价标准'], whiteboard: expected, required: true }] };
    const result = run('开始分析学习者。开始分析目标。返回流程。',
      [board([first, { ...second, speechAnchor: first.speechAnchor }], { planId: 'accepted-repeat' })], configured);
    expect(result.issues).toContainEqual(expect.objectContaining({ severity: 'warning', message: expect.stringContaining('评价标准') }));
    const correct = run('开始分析学习者。开始分析目标。返回流程。',
      [board([first, second], { planId: 'accepted-repeat' })], configured);
    expect(correct.issues).toEqual([]);
  });

  it('omits a PPT cue hidden by a board and preserves later PPT teaching', () => {
    const text = '先分析学习者。再分析内容。返回流程。';
    const result = run(text, [board([step('兴趣和已有知识', '先分析')])], outline,
      [focus('先分析', 1), focus('返回流程', 2)]);
    expect(result.actions.filter((action) => action.type === 'spotlight')).toHaveLength(1);
    expect(result.actions.find((action) => action.type === 'spotlight')).toMatchObject({ selector: { rowIndex: 2 } });
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0].message).toContain('不可见');
  });

  it('passes adopted sources, the actual PPT and all saved speech to authoring without forcing boards', async () => {
    const originalSources = '权威资料：学习者分析包括兴趣、已有知识与身体学习能力。';
    const aiCall = vi.fn(async (system, prompt) => {
      expect(system).toContain('specific visual gap');
      expect(system).toContain('at least 24px');
      expect(system).toContain('Never decide from narration length');
      const input = JSON.parse(prompt);
      expect(input.sourceEvidence.adoptedOriginalSources).toBe(originalSources);
      expect(input.actualSlide.elements).toHaveLength(content.elements.length);
      expect(input.segments).toEqual([{ id: 'saved-id', text: '画面已经充分展示。' }]);
      return JSON.stringify({ pageId: outline.id, cues: [], whiteboards: [], segments: [{ id: 'rewrite', text: '禁止改写' }] });
    });
    const result = await generateManuscriptVisualActions({ outline, content, narration: narration('画面已经充分展示。'),
      teachingSourceContext: originalSources, aiCall });
    expect(result.issues).toEqual([]);
    expect(result.actions).toEqual([{ id: 'saved-id', type: 'speech', text: '画面已经充分展示。' }]);
    expect(result.teachingToolPlan).toBeUndefined();
  });
});

describe('source-grounded process guidance recovery', () => {
  const labels = ['当前状态', '当前行动', '后续状态', '后续行动'];
  const page: SceneOutline = { ...outline, visualIntent: { representation: 'native-diagram',
    observationGoal: '沿真实流程讲解行动怎样影响后续状态',
    diagram: { topology: 'sequence', nodes: labels.map((label, index) => ({ id: `step-${index}`, label })) } } };
  const slide: GeneratedSlideContent = { elements: labels.map((label, index) => ({
    id: `flow-${index}`, type: 'text', left: 50 + index * 220, top: 180, width: 180, height: 60, rotate: 0,
    content: `<p>${label}</p>`, defaultFontName: 'Noto Sans SC', defaultColor: '#111111',
  })), relationshipPresentation: { version: 'relationship-presentation-v1', layoutVersion: 'measured-relations-v8',
    regions: [{ id: 'process', sourceFingerprint: 'source', mode: 'diagram',
      nodes: labels.map((label, index) => ({ id: `step-${index}`, label })),
      edges: [0, 1, 2].map(index => ({ id: `edge-${index}`, from: `step-${index}`, to: `step-${index + 1}` })),
      elementIds: labels.map((_, index) => `flow-${index}`),
      nodeElementIds: Object.fromEntries(labels.map((_, index) => [`step-${index}`, [`flow-${index}`]])),
      edgeElementIds: {}, frames: [] }] } };
  const manuscript: NarrationModuleOutput = { pageId: page.id, segments: [
    { id: 'first', pageId: page.id, semanticIds: [], text: '观察眼前情形。执行这次操作。' },
    { id: 'second', pageId: page.id, semanticIds: [], text: '操作后的局面改变。接下来再作选择。' },
  ] };
  const repairCues = [
    { speechId: 'first', type: 'laser', target: { elementId: 'flow-0' }, speechAnchor: { quote: '观察眼前情形' } },
    { speechId: 'first', type: 'laser', target: { elementId: 'flow-1' }, speechAnchor: { quote: '执行这次操作' } },
    { speechId: 'second', type: 'laser', target: { elementId: 'flow-2' }, speechAnchor: { quote: '操作后的局面改变' } },
    { speechId: 'second', type: 'laser', target: { elementId: 'flow-3' }, speechAnchor: { quote: '接下来再作选择' } },
  ];
  const diagnostics = (result: ReturnType<typeof compileManuscriptVisualActions>) =>
    result.issues.filter(issue => issue.id.includes(':process-guidance:'));
  const compileFlow = (cues: unknown[], overrides: Partial<Parameters<typeof compileManuscriptVisualActions>[0]> = {}) =>
    compileManuscriptVisualActions({ outline: page, content: slide, narration: manuscript,
      output: { pageId: page.id, cues }, ...overrides });

  it('follows a teacher from a table comparison into the real process and releases at the spoken conclusion', async () => {
    const text = '转发次数再多也只是同一份材料。分别去现场，才有各自取得的信息。接下来追踪一次选择的后果。先认清眼前处境，然后作出这次选择。新的局面由此形成，下一次选择也随之改变。所以不能只看眼前一步。';
    const combined = { ...slide, elements: [...slide.elements, content.elements.find(element => element.id === 'cases')!] };
    const cues = [
      focus('转发次数再多', 1, { endSpeechAnchor: { quote: '只是同一份材料' } }),
      focus('分别去现场', 2, { endSpeechAnchor: { quote: '各自取得的信息' } }),
      { speechId: 'saved-id', type: 'laser', target: { elementId: 'flow-0' },
        speechAnchor: { quote: '先认清眼前处境' }, waypoints: [
          { target: { elementId: 'flow-1' }, speechAnchor: { quote: '作出这次选择' } },
          { target: { elementId: 'flow-2' }, speechAnchor: { quote: '新的局面由此形成' } },
          { target: { elementId: 'flow-3' }, speechAnchor: { quote: '下一次选择也随之改变' } },
        ], endSpeechAnchor: { quote: '所以不能只看眼前一步' } },
    ];
    const aiCall = vi.fn().mockResolvedValue(JSON.stringify({ pageId: page.id, cues }));
    const repairAiCall = vi.fn();
    const result = await generateManuscriptVisualActions({ outline: page, content: combined,
      narration: narration(text), teacherExplanationGuidance: true, enableInteractiveWhiteboard: false, aiCall, repairAiCall });
    expect(aiCall).toHaveBeenCalledOnce(); expect(repairAiCall).not.toHaveBeenCalled();
    expect(result.issues).toEqual([]);
    expect(result.actions.filter(action => action.type === 'spotlight').map(action => action.selector)).toEqual([
      { rowIndex: 1 }, { rowIndex: 2 },
    ]);
    const timed = calibrateGeneratedVisualCues({ outline: page, elements: combined.elements,
      actions: result.actions.map(action => action.type === 'speech' ? { ...action,
        speechAlignment: { version: 'test', status: 'aligned' as const, textHash: 't', audioHash: 'a',
          spans: Array.from(text, (text, index) => ({ text, startChar: index, endChar: index + 1,
            startMs: index * 100, endMs: (index + 1) * 100 })) } } : action) });
    const laser = timed.find(action => action.type === 'laser');
    expect(laser?.waypoints?.map(waypoint => [waypoint.elementId, waypoint.speechOffsetMs])).toEqual([
      ['flow-1', text.indexOf('作出这次选择') * 100], ['flow-2', text.indexOf('新的局面由此形成') * 100],
      ['flow-3', text.indexOf('下一次选择也随之改变') * 100],
    ]);
    expect(laser?.endSpeechOffsetMs).toBe((text.indexOf('所以不能只看眼前一步') + '所以不能只看眼前一步'.length) * 100);
    expect(timed.filter(action => action.type === 'speech')).toEqual([
      expect.objectContaining({ id: 'saved-id', text }),
    ]);
  });

  it('rejects a new process cue that releases before its last waypoint without changing legacy compilation', () => {
    const text = '先看处境。再作选择。然后形成新处境。最后决定后续行动。';
    const speech = narration(text);
    const cue = { speechId: 'saved-id', type: 'laser', target: { elementId: 'flow-0' },
      speechAnchor: { quote: '先看处境' }, endSpeechAnchor: { quote: '再作选择' }, waypoints: [
        { elementId: 'flow-1', speechAnchor: { quote: '再作选择' } },
        { elementId: 'flow-2', speechAnchor: { quote: '形成新处境' } },
        { elementId: 'flow-3', speechAnchor: { quote: '后续行动' } },
      ] };
    const old = compileFlow([cue], { narration: speech });
    expect(old.actions.some(action => action.type === 'laser')).toBe(true);
    const current = compileFlow([cue], { narration: speech, teacherExplanationGuidance: true });
    expect(current.actions.some(action => action.type === 'laser')).toBe(false);
    expect(current.issues.some(issue => issue.message.includes('早于最后一个流程节点'))).toBe(true);
    expect(current.actions.filter(action => action.type === 'speech')).toEqual([{ id: 'saved-id', type: 'speech', text }]);
  });

  it('diagnoses a spotlight-only process without altering its playable first draft', () => {
    const result = compileFlow([{ ...repairCues[0], type: 'spotlight' }]);
    expect(diagnostics(result)).toHaveLength(1);
    expect(result.actions.filter(action => action.type === 'speech').map(action => action.text))
      .toEqual(manuscript.segments.map(segment => segment.text));
    expect(result.actions.some(action => action.type === 'spotlight')).toBe(true);
  });

  it('keeps correctly anchored process lasers across speech paragraphs with exact audio timing', () => {
    const result = compileFlow(repairCues);
    expect(diagnostics(result)).toEqual([]);
    const actions = result.actions.map(action => action.type === 'speech' ? { ...action,
      speechAlignment: { version: 'test', status: 'aligned' as const, textHash: 't', audioHash: 'a',
        spans: Array.from(action.text, (text, index) => ({ text, startChar: index, endChar: index + 1,
          startMs: index * 100, endMs: (index + 1) * 100 })) } } : action);
    const timed = calibrateGeneratedVisualCues({ outline: page, elements: slide.elements, actions });
    expect(timed.filter(action => action.type === 'laser').map(action => action.speechOffsetMs)).toEqual([
      0, manuscript.segments[0].text.indexOf('执行') * 100,
      0, manuscript.segments[1].text.indexOf('接下来') * 100,
    ]);
    expect(timed.filter(action => action.type === 'laser').map(action => action.elementId))
      .toEqual(['flow-0', 'flow-1', 'flow-2', 'flow-3']);
  });

  it('accepts a real two-node transition without treating a two-item comparison as a flow', () => {
    const twoNodeSlide = structuredClone(slide);
    const region = twoNodeSlide.relationshipPresentation!.regions[0];
    region.nodes = region.nodes.slice(0, 2);
    region.edges = region.edges.slice(0, 1);
    region.nodeElementIds = Object.fromEntries(Object.entries(region.nodeElementIds).slice(0, 2));
    const result = compileFlow([{ ...repairCues[0], waypoints: [{ elementId: 'flow-1',
      speechAnchor: { quote: '执行这次操作' } }] }], { content: twoNodeSlide });
    expect(result.issues).toEqual([]);
    expect(result.actions.find(action => action.type === 'laser')?.waypoints).toHaveLength(1);
  });

  it('keeps provider-authored nested waypoint targets on real connections and exact spoken anchors', async () => {
    const text = '当前状态影响当前行动，当前行动改变后续状态，后续状态影响后续行动。';
    const response = { pageId: page.id, cues: [{ speechId: 'first', type: 'laser',
      target: { elementId: 'flow-0' }, speechAnchor: { quote: '当前状态' }, waypoints: [
        { target: { elementId: 'flow-1' }, speechAnchor: { quote: '当前行动', occurrence: 0 } },
        { target: { elementId: 'flow-2' }, speechAnchor: { quote: '后续状态', occurrence: 0 } },
        { target: { elementId: 'flow-3' }, speechAnchor: { quote: '后续行动' } },
      ] }] };
    const aiCall = vi.fn().mockResolvedValue(JSON.stringify(response));
    const repairAiCall = vi.fn();
    const result = await generateManuscriptVisualActions({ outline: page, content: slide,
      narration: { pageId: page.id, segments: [{ ...manuscript.segments[0], text }] },
      enableInteractiveWhiteboard: false, aiCall, repairAiCall });
    expect(result.issues).toEqual([]);
    expect(aiCall).toHaveBeenCalledOnce();
    expect(repairAiCall).not.toHaveBeenCalled();
    const timed = calibrateGeneratedVisualCues({ outline: page, elements: slide.elements,
      actions: result.actions.map(action => action.type === 'speech' ? { ...action,
        speechAlignment: { version: 'test', status: 'aligned' as const, textHash: 't', audioHash: 'a',
          spans: Array.from(text, (text, index) => ({ text, startChar: index, endChar: index + 1,
            startMs: index * 100, endMs: (index + 1) * 100 })) } } : action) });
    const laser = timed.find(action => action.type === 'laser');
    expect(laser?.waypoints?.map(waypoint => [waypoint.elementId, waypoint.speechOffsetMs])).toEqual([
      ['flow-1', text.indexOf('当前行动') * 100], ['flow-2', text.indexOf('后续状态') * 100],
      ['flow-3', text.indexOf('后续行动') * 100],
    ]);
    expect(timed.filter(action => action.type === 'speech').map(action => action.text)).toEqual([text]);
  });

  it.each([
    { target: { elementId: 'missing' } },
    { elementId: 'flow-2', target: { elementId: 'flow-1' } },
    { target: { elementId: 'flow-2' } },
    { target: { elementId: 'flow-1' }, speechAnchor: { quote: '未讲到的内容' } },
  ])('still rejects ungrounded or conflicting nested waypoint targets: %j', invalid => {
    const result = compileFlow([{ ...repairCues[0], waypoints: [{
      speechAnchor: { quote: '执行这次操作' }, ...invalid,
    }] }]);
    expect(result.actions.some(action => action.type === 'laser')).toBe(false);
    expect(result.issues.some(issue => issue.code === 'missing-required-cue')).toBe(true);
    expect(result.actions.filter(action => action.type === 'speech').map(action => action.text))
      .toEqual(manuscript.segments.map(segment => segment.text));
  });

  it('does not require lasers for an adopted comparison or classify adjacent text as a flow', () => {
    const comparison = { ...page, visualIntent: { ...page.visualIntent!, observationGoal: '比较三个概念的静态关系',
      diagram: { ...page.visualIntent!.diagram!, topology: 'branch' as const } } };
    expect(diagnostics(compileFlow([], { outline: comparison }))).toEqual([]);
    expect(diagnostics(compileFlow([], { content: { elements: slide.elements } }))).toEqual([]);
  });

  it('rejects a waypoint that skips a real intermediate process node', () => {
    const result = compileFlow([{ ...repairCues[0], waypoints: [
      { elementId: 'flow-2', speechAnchor: { quote: '执行这次操作' } },
      { elementId: 'flow-3', speechAnchor: { quote: '。', occurrence: 1 } },
    ] }]);
    expect(result.actions.some(action => action.type === 'laser')).toBe(false);
    expect(result.issues.some(issue => issue.message.includes('没有真实连线'))).toBe(true);
  });

  it.each([undefined, true])('makes one bounded repair that appends only valid missing cues with teacher contract %s', async teacherExplanationGuidance => {
    const originalCue = { ...repairCues[0], type: 'spotlight' };
    const aiCall = vi.fn().mockResolvedValue(JSON.stringify({ pageId: page.id, cues: [originalCue] }));
    const repairAiCall = vi.fn(async (system, prompt) => {
      expect(system).toContain('LOCAL_PPT_PROCESS_GUIDANCE_REPAIR');
      expect(system.includes('TEACHER_EXPLANATION_GUIDANCE_V1:')).toBe(teacherExplanationGuidance === true);
      const request = JSON.parse(prompt);
      expect(request.existingCues).toEqual([originalCue]);
      expect(request.actualSlide.relationshipPresentation).toEqual(slide.relationshipPresentation);
      expect(request.segments).toEqual(manuscript.segments.map(({ id, text }) => ({ id, text })));
      return JSON.stringify({ pageId: page.id, cues: repairCues, segments: [{ text: '不采用的改写' }] });
    });
    const onFirstDraft = vi.fn();
    const result = await generateManuscriptVisualActions({ outline: page, content: slide, narration: manuscript,
      enableInteractiveWhiteboard: false, teacherExplanationGuidance, aiCall, repairAiCall, onFirstDraft });
    expect(aiCall).toHaveBeenCalledOnce();
    expect(repairAiCall).toHaveBeenCalledOnce();
    expect(onFirstDraft).not.toHaveBeenCalled();
    expect(diagnostics(result)).toEqual([]);
    expect(result.actions).toContainEqual(expect.objectContaining({ type: 'spotlight', elementId: 'flow-0' }));
    expect(result.actions.filter(action => action.type === 'speech').map(action => action.text))
      .toEqual(manuscript.segments.map(segment => segment.text));
  });

  it.each(['invalid-anchor', 'wrong-page', 'invalid-json', 'provider-timeout'] as const)(
    'retains the first draft and diagnostics when a repair fails: %s', async failure => {
      const raw = JSON.stringify({ pageId: page.id, cues: [{ ...repairCues[0], type: 'spotlight' }] });
      const aiCall = vi.fn().mockResolvedValue(raw);
      const repairAiCall = vi.fn(async () => {
        if (failure === 'provider-timeout') throw Object.assign(new Error('timeout'), { code: 'LLM_REQUEST_TIMEOUT' });
        return failure === 'invalid-json' ? '{' : JSON.stringify({ pageId: failure === 'wrong-page' ? 'other' : page.id,
          cues: failure === 'invalid-anchor' ? [{ ...repairCues[0], speechAnchor: { quote: '不存在' } }] : repairCues });
      });
      const result = await generateManuscriptVisualActions({ outline: page, content: slide, narration: manuscript,
        enableInteractiveWhiteboard: false, aiCall, repairAiCall });
      expect(repairAiCall).toHaveBeenCalledOnce();
      expect(diagnostics(result)).toHaveLength(1);
      expect(result.actions.some(action => action.type === 'laser')).toBe(false);
      expect(result.actions.some(action => action.type === 'spotlight')).toBe(true);
    });

  it('keeps source-version and permission failures authoritative during cue repair', async () => {
    const error = Object.assign(new Error('identity changed'), { code: 'TASK_VERSION_CONFLICT' });
    await expect(generateManuscriptVisualActions({ outline: page, content: slide, narration: manuscript,
      enableInteractiveWhiteboard: false,
      aiCall: vi.fn().mockResolvedValue(JSON.stringify({ pageId: page.id, cues: [] })),
      repairAiCall: vi.fn().mockRejectedValue(error) })).rejects.toBe(error);
  });
});
