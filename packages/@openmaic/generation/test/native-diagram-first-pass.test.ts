import { describe, expect, it, vi } from 'vitest';
import type { PPTElement, PPTLineElement, PPTShapeElement, PPTTextElement } from '@openmaic/dsl';
import { generateSceneContent } from '../src/scene-generator.js';
import { compileMeasuredDiagramComponent, DiagramAllocationError } from '../src/diagram-compiler.js';
import type { SceneOutline } from '../src/outline-types.js';
import { TextLayoutError, type TextMeasure } from '../src/text-layout-compiler.js';
import type { AICallFn } from '../src/index.js';
import { previousUnmeasuredDiagramPrompt, previousMeasuredDiagramPrefixPrompts, restoredComponentAuthoringContract, isPreviousMeasuredDiagramPrompt } from '../src/restored-component-authoring-contract.js';
import { groundNativeDiagram } from '../src/native-diagram-grounding.js';

const measure: TextMeasure = ({ text, fontSize, padding, lineHeight }) => ({
  naturalWidth: [...text].reduce((width, char) => width + fontSize * (/\s/u.test(char) ? 0.25 : /[\dA-Za-z?]/u.test(char) ? 0.5 : 1), 0),
  height: padding * 2 + fontSize * lineHeight, lines: [text],
});
const page: SceneOutline = { id: 'first-pass', type: 'slide', title: '完整关系', description: '关系及解释保持完整', keyPoints: [], order: 0,
  presentationTypography: { bodyFontSize: 18, minimumBodyFontSize: 16, titleFontSize: 32, minimumTitleFontSize: 28 } };
const branch = { topology: 'branch' as const,
  nodes: [{ id: 'new-info', label: '新信息' }, { id: 'compatible', label: '与原有认知结构相容？' },
    { id: 'assimilation', label: '同化：融入现有结构' }, { id: 'accommodation', label: '顺应：调整或重塑结构' }, { id: 'understanding', label: '新的理解' }],
  edges: [{ from: 'new-info', to: 'compatible' }, { from: 'compatible', to: 'assimilation', label: '相容' },
    { from: 'compatible', to: 'accommodation', label: '冲突或不兼容' },
    { from: 'assimilation', to: 'understanding' }, { from: 'accommodation', to: 'understanding' }] };
const stages = ['教学目标分析', '情境创设', '信息资源设计', '自主学习设计', '协作学习环境设计', '学习效果评价设计', '强化练习设计'];
const sequence = { topology: 'sequence' as const, nodes: stages.map((label, i) => ({ id: `step${i + 1}`, label: `${i + 1} ${label}` })),
  edges: stages.slice(1).map((_, i) => ({ from: `step${i + 1}`, to: `step${i + 2}` })) };
const convergingBranch = { topology: 'branch' as const,
  nodes: [{ id: 'top', label: '物体上端' }, { id: 'bottom', label: '物体下端' }, { id: 'hole', label: '小孔' },
    { id: 'screen-bottom', label: '屏的下部' }, { id: 'screen-top', label: '屏的上部' }],
  edges: [{ from: 'top', to: 'hole', label: '穿过小孔' }, { from: 'bottom', to: 'hole', label: '穿过小孔' },
    { from: 'hole', to: 'screen-bottom', label: '到达下部' }, { from: 'hole', to: 'screen-top', label: '到达上部' }] };

describe('native diagrams in the original single-response generation path', () => {
  const nativeSequence = { topology: 'graph' as const,
    nodes: [{ id: 'state', label: '当前状态' }, { id: 'act', label: '当前行动' }, { id: 'next', label: '后续状态' }],
    edges: [{ from: 'state', to: 'act', label: '影响选择' }, { from: 'act', to: 'next', label: '改变状态' }] };
  const nativeDrawing = (inline = false): PPTElement[] => [
    ...nativeSequence.nodes.flatMap((node, index) => {
      const box = { left: 60 + 290 * index, top: 233, width: 155, height: 54, rotate: 0 };
      const label = { content: `<p>${node.label}</p>`, defaultFontName: 'Noto Sans SC', defaultColor: '#334155', align: 'middle' as const };
      const shape = { id: `surface-${index}`, type: 'shape' as const, ...box, path: 'M0 0 L1 0 L1 1 L0 1 Z',
        viewBox: [1, 1] as [number, number], fill: '#EFF6FF', fixedRatio: false, ...(inline ? { text: label } : {}) };
      return inline ? [shape] : [shape, { id: `label-${index}`, type: 'text' as const, ...box, ...label }];
    }),
    ...nativeSequence.edges.flatMap((edge, index) => [{ id: `arrow-${index}`, type: 'line' as const, left: 222 + 290 * index,
      top: 260, width: 3, start: [0, 0] as [number, number], end: [121, 0] as [number, number],
      style: 'solid' as const, color: '#64748B', points: ['', 'arrow'] as ['', 'arrow'] },
    { id: `relation-label-${index}`, type: 'text' as const, left: 220 + 290 * index, top: 182, width: 120, height: 44,
      rotate: 0, content: `<p>${edge.label}</p>`, defaultFontName: 'Noto Sans SC', defaultColor: '#334155' }]),
  ];

  it.each([false, true])('grounds a fully native drawing from exact labels and real directed endpoints (inline: %s)', async (inline) => {
    const elements = nativeDrawing(inline), before = structuredClone(elements);
    const ai = vi.fn(async () => JSON.stringify({ elements }));
    const result = await generateSceneContent({ ...page, visualIntent: { representation: 'native-diagram',
      observationGoal: '观察实际方向', diagram: nativeSequence } }, ai, { componentAuthoring: true,
      preserveNativeComposition: true, nativeDesignBaseline: '4615a98d', nativeAuthoringMode: 'whole-page', textMeasure: measure,
      retainNativeDraftOnMeasurementFailure: true, retainDiagramDraftOnAllocationFailure: true });
    expect(ai).toHaveBeenCalledOnce();
    if (!result || !('elements' in result)) throw new Error('Expected a usable native drawing');
    expect(result.elements).toHaveLength(elements.length);
    const region = result.relationshipPresentation!.regions[0]!;
    expect(region.nodes).toEqual(nativeSequence.nodes);
    expect(region.edges.map(({ from, to, label }) => ({ from, to, label }))).toEqual(nativeSequence.edges);
    expect(region.edgeElementIds['arrow-0']).toEqual(['arrow-0', 'relation-label-0']);
    expect(result.contentBindings).toContainEqual({ sourceContentId: 'diagram-node:state', elementId: 'surface-0' });
    expect(result.qualityDiagnostics ?? []).not.toContainEqual(expect.stringContaining('Missing adopted native diagram'));
    expect(elements).toEqual(before);
  });

  it.each(['missing-arrow', 'reverse-arrow', 'remote-arrow', 'missing-label', 'body-only', 'ambiguous-node', 'extra-edge', 'double-arrow'] as const)(
    'does not certify a native graph with %s from keyword presence', (failure) => {
      const elements = nativeDrawing();
      const arrow = elements.find((element): element is PPTLineElement => element.id === 'arrow-0')!;
      if (failure === 'missing-arrow') elements.splice(elements.indexOf(arrow), 1);
      if (failure === 'reverse-arrow') arrow.points = ['arrow', ''];
      if (failure === 'remote-arrow') arrow.top += 150;
      if (failure === 'missing-label') elements.splice(elements.findIndex(({ id }) => id === 'relation-label-0'), 1);
      if (failure === 'body-only') return expect(groundNativeDiagram([{ ...elements.find((element) => element.type === 'text')!,
        content: '<p>当前状态 影响选择 当前行动 改变状态 后续状态</p>' } as PPTElement], nativeSequence, page.id)).toBeUndefined();
      if (failure === 'ambiguous-node') elements.push({ ...elements.find(({ id }) => id === 'label-0')!, id: 'duplicate-label', top: 350 });
      if (failure === 'extra-edge') elements.push({ ...arrow, id: 'unadopted-return', points: ['arrow', ''] });
      if (failure === 'double-arrow') arrow.points = ['arrow', 'arrow'];
      expect(groundNativeDiagram(elements, nativeSequence, page.id)).toBeUndefined();
    },
  );

  it('compares mathematical source labels as plain text and decodes native HTML exactly once', () => {
    const elements = nativeDrawing();
    const label = elements.find((element): element is PPTTextElement => element.id === 'label-0')!;
    const plan = { ...nativeSequence, nodes: [{ id: 'state', label: '条件 x < y 且 y > 0' }, ...nativeSequence.nodes.slice(1)] };
    label.content = '<p>条件 x &lt; y 且 y &gt; 0</p>';
    expect(groundNativeDiagram(elements, plan, page.id)).toBeDefined();
    label.content = '<p>条件 x &gt; y 且 y &lt; 0</p>';
    expect(groundNativeDiagram(elements, plan, page.id)).toBeUndefined();
    label.content = '<p>条件 x &amp;lt; y 且 y &gt; 0</p>';
    expect(groundNativeDiagram(elements, plan, page.id)).toBeUndefined();
  });
  const requiredRowCatalog = [{ id: 'intro', text: '先比较证据，再检查条件。' },
    { id: 'condition-row', text: '判断标准：不能结合，或者结合后不能延续，都符合条件。', required: false },
    { id: 'condition-label', text: '判断标准', required: false },
    { id: 'condition-body', text: '不能结合，或者结合后不能延续，都符合条件。', required: false }];
  const requiredRows = [{ id: 'required-condition', alternatives: [['condition-row'], ['condition-label', 'condition-body']] }];
  const originalBody = { id: 'intro', type: 'text', left: 60, top: 150, width: 400, height: 100,
    contentRef: 'intro', content: '<p style="font-size:18px"></p>' };

  it('owns the adopted single-group domain drawing and its complete group title in the same original response', async () => {
    const diagram = { topology: 'graph' as const, rendering: 'directed-segment' as const,
      nodes: [{ id: 'ray-source', label: '光源', mark: 'point' as const },
        { id: 'ray-target', label: '被照到的物体或屏', mark: 'surface' as const }],
      edges: [{ from: 'ray-source', to: 'ray-target', label: '光的传播方向' }],
      graphGroups: [{ id: 'g2', label: '光线模型示意', nodeIds: ['ray-source', 'ray-target'] }] };
    const before = structuredClone(diagram), failure = vi.fn();
    const ai = vi.fn<AICallFn>(async () => JSON.stringify({ elements: [originalBody] }));
    const result = await generateSceneContent({ ...page, visualIntent: { representation: 'native-diagram', observationGoal: '观察实际方向', diagram } },
      ai, { componentAuthoring: true, preserveNativeComposition: true, nativeDesignBaseline: '4615a98d',
        authoringContent: [{ id: 'intro', text: '完整的已采用正文。' }], authoringRequirements: [],
        retainDiagramDraftOnAllocationFailure: true, textMeasure: measure, onFailure: failure });
    expect(ai).toHaveBeenCalledOnce(); expect(failure).not.toHaveBeenCalled();
    expect(diagram).toEqual(before);
    if (!result || !('elements' in result)) throw new Error('Expected a complete native domain drawing');
    const region = result.relationshipPresentation!.regions[0]!;
    expect(region.groups).toEqual(diagram.graphGroups);
    expect(region.nodes).toEqual(diagram.nodes);
    expect(region.edges).toHaveLength(1); expect(region.frames).toHaveLength(1);
    expect(result.elements.find(element => element.id === `${region.id}-group-g2`)).toMatchObject({
      type: 'text', content: expect.stringContaining('光线模型示意') });
    expect(result.qualityDiagnostics ?? []).not.toContainEqual(expect.stringMatching(/^Missing adopted native diagram:/u));
  });

  it('compiles a missing mandatory OR unit from its exact catalog row in measured empty space in the same response', async () => {
    const source = JSON.stringify({ elements: [originalBody] }), ai = vi.fn<AICallFn>(async () => source), failure = vi.fn();
    const content = await generateSceneContent(page, ai, { componentAuthoring: true, preserveNativeComposition: true,
      nativeDesignBaseline: '4615a98d', authoringContent: requiredRowCatalog, authoringRequirements: requiredRows,
      textMeasure: measure, onFailure: failure });
    expect(ai).toHaveBeenCalledOnce(); expect(failure).not.toHaveBeenCalled();
    const [system, prompt] = ai.mock.calls[0]!;
    expect(system).toContain('a whole row OR both its label and content');
    expect(system).not.toContain('There is no missing-point insertion afterward');
    expect(prompt).toContain('Required complete display units');
    if (!content || !('elements' in content)) throw new Error('Expected the adopted complete condition');
    const owner = content.elements.find(({ id }) => id === `${page.id}-adopted-units`)!;
    expect(owner.type).toBe('text'); if (owner.type !== 'text') throw new Error('Expected editable text');
    expect(owner.content).toContain(requiredRowCatalog[1]!.text);
    expect(content.contentBindings).toContainEqual({ sourceContentId: 'condition-row', elementId: owner.id });
    expect(content.elements.find(({ id }) => id === originalBody.id)).toMatchObject({ left: 60, top: 150, width: 400 });
    expect(content.qualityDiagnostics ?? []).not.toContainEqual(expect.stringMatching(/^Missing adopted display unit:/u));
    expect(source).toBe(JSON.stringify({ elements: [originalBody] }));
  });

  it.each(['whole', 'split'] as const)('keeps a complete %s required representation and never duplicates its owner', async (kind) => {
    const fields = kind === 'whole' ? [{ ...originalBody, id: 'existing-row', contentRef: 'condition-row' }]
      : [{ ...originalBody, id: 'existing-label', contentRef: 'condition-label' },
        { ...originalBody, id: 'existing-content', top: 300, contentRef: 'condition-body' }];
    const result = await generateSceneContent(page, async () => JSON.stringify({ elements: fields }), {
      componentAuthoring: true, preserveNativeComposition: true, nativeDesignBaseline: '4615a98d',
      authoringContent: requiredRowCatalog, authoringRequirements: requiredRows, textMeasure: measure });
    if (!result || !('elements' in result)) throw new Error('Expected original complete slots');
    expect(result.elements.map(({ id }) => id)).toEqual(fields.map(({ id }) => id));
  });

  it('does not mark a lone row label complete and keeps an occupied draft without covering content', async () => {
    const panel = { id: 'occupied', type: 'shape', left: 50, top: 126, width: 900, height: 386.5,
      rotate: 0, path: 'M0 0H900V386.5H0Z', viewBox: [900, 386.5], fill: '#FFFFFF', fixedRatio: false };
    const source = { elements: [panel, { ...originalBody, contentRef: 'condition-label' }] }, before = structuredClone(source), failure = vi.fn();
    const result = await generateSceneContent(page, async () => JSON.stringify(source), { componentAuthoring: true,
      preserveNativeComposition: true, nativeDesignBaseline: '4615a98d', authoringContent: requiredRowCatalog,
      authoringRequirements: requiredRows, textMeasure: measure, onFailure: failure });
    expect(failure).not.toHaveBeenCalled(); expect(source).toEqual(before);
    if (!result || !('elements' in result)) throw new Error('Expected retained original draft');
    expect(result.elements.map(({ id }) => id)).toEqual(source.elements.map(({ id }) => id));
    expect(result.qualityDiagnostics).toContainEqual(expect.stringMatching(/^Missing adopted display unit: required-condition;/u));
    expect(result.contentBindings).not.toContainEqual(expect.objectContaining({ sourceContentId: 'condition-row' }));
  });

  it('keeps the archived native8/9 contract without mandatory-unit opt-in', async () => {
    const ai = vi.fn<AICallFn>(async () => JSON.stringify({ elements: [originalBody] }));
    const result = await generateSceneContent(page, ai, { componentAuthoring: true, preserveNativeComposition: true,
      nativeDesignBaseline: '4615a98d', authoringContent: requiredRowCatalog, textMeasure: measure });
    if (!result || !('elements' in result)) throw new Error('Expected original archived slots');
    expect(result.elements.map(({ id }) => id)).toEqual([originalBody.id]);
    expect(ai.mock.calls[0]![0]).toContain('There is no missing-point insertion afterward');
    expect(ai.mock.calls[0]![1]).not.toContain('Required complete display units');
  });

  it.each([true, false])('compiles a complete graph from a mislabeled native component (archived plan: %s)', async (archivedPlan) => {
    const diagram = { topology: 'graph' as const, ...(archivedPlan ? { rendering: 'directed-segment' as const } : {}),
      nodes: ['a', 'b', 'c'].map(id => ({ id, label: `真实对象${id}`, mark: 'point' as const })),
      edges: [{ from: 'a', to: 'b', label: '开始' }, { from: 'b', to: 'c', label: '测量' }, { from: 'c', to: 'b', label: '失败时重试' }] };
    const before = structuredClone(diagram), failure = vi.fn();
    const response = JSON.stringify({ elements: [originalBody], components: [{ ...diagram, rendering: 'directed-segment',
      type: 'diagram', id: 'domain', left: 510, top: 150, width: 440, height: 340 }] });
    const author = vi.fn<AICallFn>(async () => response);
    const result = await generateSceneContent({ ...page, visualIntent: { representation: 'native-diagram', observationGoal: '保留领域关系', diagram } },
      author, { componentAuthoring: true, nativeAuthoringMode: 'whole-page',
        preserveNativeComposition: true, nativeDesignBaseline: '4615a98d', authoringContent: requiredRowCatalog,
        retainNativeDraftOnMeasurementFailure: true, textMeasure: measure, onFailure: failure });
    expect(author).toHaveBeenCalledOnce();
    expect(failure).not.toHaveBeenCalled();
    expect(diagram).toEqual(before);
    if (archivedPlan) {
      expect(author.mock.calls[0]![1]).toContain(JSON.stringify(before));
      expect(author.mock.calls[0]![1]).toContain('before an optional selected annotation: []. Choose');
    }
    if (!result || !('elements' in result)) throw new Error('Expected the original body and complete graph');
    expect(result.elements.map(({ id }) => id)).toContain(originalBody.id);
    expect(result.elements.filter(({ type }) => type === 'line')).toHaveLength(diagram.edges.length);
    const region = result.relationshipPresentation!.regions[0]!;
    expect(result.relationshipPresentation!.validation?.status).not.toBe('needs-review');
    expect(region.nodes).toEqual(diagram.nodes);
    expect(region.edges.map(({ id: _id, ...edge }) => edge)).toEqual(diagram.edges);
  });

  it('shares glyph requests within one page and starts a fresh measurement cache for the next page', async () => {
    const measured = vi.fn<TextMeasure>(async (input) => measure(input));
    const response = JSON.stringify({ elements: [{ id: 'body', type: 'text', left: 60, top: 150,
      width: 400, height: 100, contentRef: 'adopted', content: '<p style="font-size:18px"></p>' }] });
    const options = { componentAuthoring: true, preserveNativeComposition: true, nativeDesignBaseline: '4615a98d' as const,
      authoringContent: [{ id: 'adopted', text: '完整可见正文' }], textMeasure: measured };
    const first = await generateSceneContent(page, async () => response, options);
    const firstRequests = measured.mock.calls.map(([input]) => JSON.stringify(input));
    expect(new Set(firstRequests).size).toBe(firstRequests.length);
    measured.mockClear();
    const second = await generateSceneContent(page, async () => response, options);
    expect(measured.mock.calls.map(([input]) => JSON.stringify(input))).toEqual(firstRequests);
    expect(second).toEqual(first);
  });

  it.each(['unavailable', 'content-fit'] as const)('retains executable native9 content after %s measurement without changing the legacy opt-out', async (reason) => {
    const source = { id: 'retained-body', type: 'text', left: 60, top: 150, width: 400, height: 100,
      contentRef: 'adopted', content: '<p style="font-size:18px"></p>' };
    const raw = JSON.stringify({ elements: [source] });
    for (const retain of [true, false]) {
      const failure = vi.fn(), ai = vi.fn<AICallFn>(async () => raw);
      const result = await generateSceneContent(page, ai, { componentAuthoring: true,
        preserveNativeComposition: true, nativeDesignBaseline: '4615a98d',
        authoringContent: [{ id: 'adopted', text: '完整可见正文' }],
        retainNativeDraftOnMeasurementFailure: retain, onFailure: failure,
        textMeasure: () => { throw reason === 'content-fit' ? new TextLayoutError('native text exceeds its authored box')
          : new Error('Playback text measurement is unavailable'); } });
      expect(ai).toHaveBeenCalledOnce();
      if (!retain) { expect(result).toBeNull(); expect(failure).toHaveBeenCalledOnce(); continue; }
      expect(failure).not.toHaveBeenCalled();
      if (!result || !('elements' in result)) throw new Error('Expected the executable paid draft');
      expect(result.elements).toHaveLength(1);
      expect(result.elements[0]).toMatchObject({ id: source.id, left: source.left, top: source.top, width: source.width,
        height: source.height, content: expect.stringContaining('完整可见正文') });
      expect(result.qualityDiagnostics).toContainEqual(expect.stringContaining('measurement was unavailable'));
      expect(raw).toBe(JSON.stringify({ elements: [source] }));
    }
  });

  it('retains native9 body and the adopted graph plan when an existing graph owner cannot be measured', async () => {
    const plan = { topology: 'graph' as const, nodes: [{ id: 'a', label: '观察' }, { id: 'b', label: '解释' }],
      edges: [{ from: 'a', to: 'b' }] };
    const before = structuredClone(plan), failure = vi.fn();
    const result = await generateSceneContent({ ...page, visualIntent: { representation: 'native-diagram', observationGoal: '保留观察到解释的关系', diagram: plan } },
      async () => JSON.stringify({ elements: [{ id: 'body', type: 'text', left: 60, top: 150, width: 400, height: 100,
        contentRef: 'adopted', content: '<p></p>' }], components: [{ type: 'diagram', id: 'graph', left: 510, top: 150, width: 440, height: 280 }] }),
      { componentAuthoring: true, preserveNativeComposition: true, nativeDesignBaseline: '4615a98d',
        authoringContent: [{ id: 'adopted', text: '完整可见正文' }], retainNativeDraftOnMeasurementFailure: true,
        textMeasure: () => { throw new Error('Playback text measurement is unavailable'); }, onFailure: failure });
    expect(failure).not.toHaveBeenCalled(); expect(plan).toEqual(before);
    if (!result || !('elements' in result)) throw new Error('Expected the native body with honest missing-graph diagnosis');
    expect(result.elements).toHaveLength(1); expect(result.relationshipPresentation).toBeUndefined();
    expect(result.qualityDiagnostics).toContainEqual(expect.stringMatching(/^Missing adopted native diagram:/u));
  });

  it.each(['before-authoring', 'native-pass'] as const)('propagates measurement cancellation %s without a repeated model request', async (stage) => {
    const cancelled = Object.assign(new Error('cancelled'), { name: 'AbortError' }), ai = vi.fn<AICallFn>(async () =>
      JSON.stringify({ elements: [{ id: 'body', type: 'text', left: 60, top: 150, width: 400, height: 100,
        contentRef: 'adopted', content: '<p></p>' }] }));
    const failure = vi.fn();
    await expect(generateSceneContent(page, ai, { componentAuthoring: true, preserveNativeComposition: true,
      nativeDesignBaseline: '4615a98d', authoringContent: [{ id: 'adopted', text: '完整可见正文' }],
      retainNativeDraftOnMeasurementFailure: true, onFailure: failure, textMeasure: (input) => {
        if (stage === 'before-authoring' || input.width === 400) throw cancelled;
        return measure(input);
      } })).rejects.toBe(cancelled);
    expect(ai).toHaveBeenCalledTimes(stage === 'before-authoring' ? 0 : 1); expect(failure).not.toHaveBeenCalled();
  });

  it('keeps unknown infrastructure failures technical and never treats an empty draft as usable', async () => {
    const failure = vi.fn();
    const options = { componentAuthoring: true, preserveNativeComposition: true, nativeDesignBaseline: '4615a98d' as const,
      authoringContent: [{ id: 'adopted', text: '完整可见正文' }], retainNativeDraftOnMeasurementFailure: true,
      textMeasure: () => { throw new Error('unknown storage identity conflict'); }, onFailure: failure };
    const result = await generateSceneContent(page, async () => JSON.stringify({ elements: [{ id: 'body', type: 'text',
      left: 60, top: 150, width: 400, height: 100, contentRef: 'adopted', content: '<p></p>' }] }), options);
    expect(result).toBeNull(); expect(failure).toHaveBeenCalledWith(expect.objectContaining({ code: 'invalid-model-output' }));
    failure.mockClear();
    expect(await generateSceneContent(page, async () => JSON.stringify({ elements: [] }), { ...options,
      textMeasure: () => { throw new Error('Playback text measurement is unavailable'); } })).toBeNull();
    expect(failure).toHaveBeenCalledWith(expect.objectContaining({ code: 'invalid-model-output' }));
  });

  it('applies connector marker clearance only to exact catalog-bound native ports in the first-authoring path', async () => {
    const panels = [120, 240].map((top, index) => ({ id: `card-${index}`, type: 'shape', left: 100, top,
      width: 100, height: 50, rotate: 0, viewBox: [100, 50], path: 'M0 0H100V50H0Z', fixedRatio: false, fill: '#123456',
      outline: { color: '#123456', width: 2, style: 'solid' }, text: { contentRef: `body-${index}`,
        content: '<p style="font-size:18px"></p>', padding: 0 } }));
    const arrow = { id: 'authored-connector', type: 'line', left: 150, top: 170, width: 2,
      start: [0, 0], end: [0, 70], points: ['', 'arrow'], color: '#123456', style: 'solid' };
    const raw = JSON.stringify({ elements: [...panels, arrow] });
    for (const references of [true, false]) {
      const content = await generateSceneContent(page, async () => raw, { componentAuthoring: true, preserveNativeComposition: true,
        nativeDesignBaseline: '4615a98d', textMeasure: measure,
        ...(references ? { authoringContent: [{ id: 'body-0', text: '观察' }, { id: 'body-1', text: '解释' }] } : {}) });
      if (!content || !('elements' in content)) throw new Error('Expected unchanged native content and its existing connector');
      expect(content.elements.find(({ id }) => id === arrow.id)).toMatchObject({
        start: [0, references ? 7 : 0], end: [0, references ? 60 : 70] });
      expect(content.relationshipPresentation).toBeUndefined();
      if (references) expect(content.qualityDiagnostics ?? []).toEqual([]);
    }
  });

  const ownedPlan = { topology: 'graph' as const,
    nodes: [{ id: 'observe', label: '观察' }, { id: 'compare', label: '比较' }, { id: 'explain', label: '解释' }],
    edges: [{ from: 'observe', to: 'compare', label: '整理证据' }, { from: 'compare', to: 'explain', label: '形成推论' }] };
  const ownedOutline: SceneOutline = { ...page, visualIntent: { representation: 'native-diagram',
    observationGoal: '保留真实节点与方向', diagram: ownedPlan } };
  const ownedBody = { id: 'adopted-body', type: 'text', left: 60, top: 150, width: 400, height: 100,
    contentRef: 'statement', content: '<p style="font-size:18px"></p>' };
  const ownedOptions = { componentAuthoring: true, preserveNativeComposition: true,
    nativeDesignBaseline: '4615a98d' as const, authoringContent: [{ id: 'statement', text: '采用的解释内容' }], textMeasure: measure };

  it.each([false, true])('keeps one complete diagram with an explicitly empty body catalog (authored component: %s)', async (authored) => {
    const diagram = { topology: 'graph' as const,
      nodes: [{ id: 'object', label: '同一个三角形' }, { id: 'sides', label: '等腰三角形' }, { id: 'angles', label: '直角三角形' }],
      edges: [{ from: 'object', to: 'sides', label: '按边分类' }, { from: 'object', to: 'angles', label: '按角分类' }],
      annotation: '分类维度不同，同一对象可以同时满足两类。' };
    const title = { id: 'title', type: 'text', textType: 'title', left: 50, top: 50, width: 900, height: 60,
      content: '<p>同一对象，不同分类维度</p>' };
    const outline: SceneOutline = { ...page, title: '同一对象，不同分类维度', displayGroups: [],
      description: '这是页面规划，不是需要补上屏的正文。',
      visualIntent: { representation: 'native-diagram', observationGoal: '观察可以并存的分类', diagram } };
    const before = structuredClone(outline), failure = vi.fn();
    const ai = vi.fn<AICallFn>(async () => JSON.stringify({ elements: [title],
      ...(authored ? { components: [{ kind: 'diagram', id: 'authored-graph', left: 510, top: 150, width: 440, height: 280 }] } : {}) }));
    const result = await generateSceneContent(outline, ai, { ...ownedOptions,
      authoringContent: [], authoringRequirements: [], onFailure: failure });
    expect(ai).toHaveBeenCalledOnce(); expect(failure).not.toHaveBeenCalled();
    expect(outline).toEqual(before);
    if (!result || !('elements' in result)) throw new Error('Expected a complete diagram-only page');
    expect(result.relationshipPresentation!.regions).toHaveLength(1);
    const region = result.relationshipPresentation!.regions[0]!;
    expect(region.nodes).toEqual(diagram.nodes);
    expect(region.edges.map(({ from, to, label }) => ({ from, to, label }))).toEqual(diagram.edges);
    expect(region.frames).toHaveLength(1);
    expect(result.elements.filter((element) => element.type === 'line')).toHaveLength(2);
    expect(result.elements.filter((element) => !region.elementIds.includes(element.id))).toHaveLength(1);
    expect(result.elements.some((element) => element.type === 'text' && element.content.includes(diagram.annotation))).toBe(true);
    if (authored) expect(region.id).toBe(`${page.id}-component-0`);
    expect(result.qualityDiagnostics ?? []).toEqual([]);
  });

  it.each(['unknown-endpoint', 'no-edges'] as const)('rejects an empty catalog with a %s graph before requesting content', async (kind) => {
    const ai = vi.fn<AICallFn>(async () => JSON.stringify({ elements: [] }));
    const outline: SceneOutline = { ...ownedOutline, displayGroups: [], visualIntent: { ...ownedOutline.visualIntent!,
      diagram: { ...ownedPlan, edges: kind === 'no-edges' ? [] : [{ from: 'observe', to: 'unknown' }] } } };
    await expect(generateSceneContent(outline, ai, { ...ownedOptions, authoringContent: [] }))
      .rejects.toMatchObject({ name: 'DiagramValidationError' });
    expect(ai).not.toHaveBeenCalled();
  });

  it('does not infer a diagram from an empty catalog without an adopted graph', async () => {
    const title = { id: 'title-only', type: 'text', left: 50, top: 50, width: 900, height: 60, content: '<p>原页面</p>' };
    const result = await generateSceneContent(page, async () => JSON.stringify({ elements: [title] }),
      { ...ownedOptions, authoringContent: [] });
    if (!result || !('elements' in result)) throw new Error('Expected the original native element');
    expect(result.relationshipPresentation).toBeUndefined();
    expect(result.elements.map(({ id }) => id)).toEqual(['title-only']);
  });

  it('compiles the adopted graph once in measured empty space when a reference response omits its placeholder', async () => {
    const response = JSON.stringify({ elements: [ownedBody] });
    const ai = vi.fn<AICallFn>(async () => response);
    const failure = vi.fn();
    const content = await generateSceneContent(ownedOutline, ai, { ...ownedOptions, onFailure: failure });
    expect(ai).toHaveBeenCalledOnce(); expect(failure).not.toHaveBeenCalled();
    expect(response).toBe(JSON.stringify({ elements: [ownedBody] }));
    if (!content || !('elements' in content)) throw new Error('Expected the adopted native graph');
    const region = content.relationshipPresentation!.regions[0]!;
    expect(content.relationshipPresentation!.regions).toHaveLength(1);
    expect(region.nodes).toEqual(ownedPlan.nodes);
    expect(region.edges.map(({ id: _id, ...edge }) => edge)).toEqual(ownedPlan.edges);
    expect(region.frames).toHaveLength(1);
    expect(content.elements.filter((element) => element.type === 'line')).toHaveLength(ownedPlan.edges.length);
    expect(content.elements.find((element) => element.id === ownedBody.id)).toMatchObject({
      left: ownedBody.left, top: ownedBody.top, width: ownedBody.width, content: expect.stringContaining('采用的解释内容') });
    for (const ids of Object.values(region.nodeElementIds)) for (const id of ids) {
      const node = content.elements.find((element) => element.id === id)!;
      expect(node.left).toBeGreaterThanOrEqual(ownedBody.left + ownedBody.width + 8);
      if (node.type === 'shape') expect(node.text?.content).toContain('font-size:18px');
    }
    for (const node of ownedPlan.nodes) expect(content.contentBindings).toContainEqual({
      sourceContentId: `diagram-node:${node.id}`, elementId: `${region.id}-node-${node.id}` });
    expect(content.qualityDiagnostics ?? []).toEqual([]);
  });

  it('certifies a real gap below the smallest sampled height without shrinking the font or moving the panel', async () => {
    // The heading leaves y=126..230 (104px) after the 8px peer clearance.
    const panel = { id: 'lower-panel', type: 'shape', left: 50, top: 238, width: 900, height: 274.5,
      fill: '#E2E8F0', path: 'M0 0H1V1H0Z', viewBox: [1, 1], fixedRatio: false };
    const ai = vi.fn<AICallFn>(async () => JSON.stringify({ elements: [panel] }));
    const content = await generateSceneContent(ownedOutline, ai, ownedOptions);
    expect(ai).toHaveBeenCalledOnce();
    if (!content || !('elements' in content)) throw new Error('Expected graph above the fixed panel');
    expect(content.elements.find(element => element.id === panel.id)).toMatchObject(panel);
    expect(content.relationshipPresentation?.regions[0]?.nodes).toEqual(ownedPlan.nodes);
    for (const element of content.elements) if (element.type !== 'line' && element.id !== panel.id) {
      expect(element.top).toBeGreaterThanOrEqual(126);
      expect(element.top + element.height).toBeLessThanOrEqual(panel.top - 8);
      if (element.type === 'shape') expect(element.text?.content).toContain('font-size:18px');
    }
    expect(content.qualityDiagnostics ?? []).toEqual([]);
  });

  it('keeps an existing graph owner and does not add a second copy in reference mode', async () => {
    const content = await generateSceneContent(ownedOutline, async () => JSON.stringify({ elements: [ownedBody],
      components: [{ type: 'diagram', left: 510, top: 150, width: 440, height: 280 }] }), ownedOptions);
    if (!content || !('elements' in content)) throw new Error('Expected existing native owner');
    expect(content.relationshipPresentation!.regions).toHaveLength(1);
    expect(content.relationshipPresentation!.regions[0]!.id).toBe(`${page.id}-component-0`);
    expect(content.elements.filter((element) => element.type === 'line')).toHaveLength(ownedPlan.edges.length);
    expect(content.qualityDiagnostics ?? []).toEqual([]);
  });

  it('uses another measured blank region instead of placing an omitted graph over an authored panel', async () => {
    const panel = { id: 'right-peer-panel', type: 'shape', left: 510, top: 126, width: 440, height: 386.5,
      fill: '#E2E8F0', path: 'M0 0H1V1H0Z', viewBox: [1, 1], fixedRatio: false };
    const content = await generateSceneContent(ownedOutline, async () => JSON.stringify({ elements: [panel] }), ownedOptions);
    if (!content || !('elements' in content)) throw new Error('Expected graph beside fixed native panel');
    expect(content.elements.find((element) => element.id === panel.id)).toMatchObject(panel);
    const region = content.relationshipPresentation!.regions[0]!;
    for (const id of region.elementIds) {
      const element = content.elements.find((candidate) => candidate.id === id)!;
      expect(element.left).toBeLessThan(panel.left - 8);
      if (element.type !== 'line') expect(element.left + element.width).toBeLessThanOrEqual(panel.left - 8);
    }
    expect(content.qualityDiagnostics ?? []).toEqual([]);
  });

  it.each(['occupied', 'measurement-unavailable', 'graph-unmeasured'] as const)(
    'retains the original executable draft and diagnoses a missing adopted graph when %s', async (reason) => {
      const native = reason === 'occupied' ? [{ id: 'retained-panel', type: 'shape', left: 50, top: 126,
        width: 900, height: 386.5, fill: '#E2E8F0', path: 'M0 0H1V1H0Z', viewBox: [1, 1], fixedRatio: false }]
        : [{ ...ownedBody, content: '<p style="font-size:18px">采用的解释内容</p>' }];
      const measured: TextMeasure = (input) => {
        if (reason === 'measurement-unavailable' && input.text.includes('采用的解释内容')
          || reason === 'graph-unmeasured' && ownedPlan.nodes.some((node) => node.label === input.text)) throw new Error('measurement unavailable');
        return measure(input);
      };
      const failure = vi.fn();
      const content = await generateSceneContent(ownedOutline, async () => JSON.stringify({ elements: native }),
        { ...ownedOptions, textMeasure: measured, retainDiagramDraftOnAllocationFailure: true, onFailure: failure });
      expect(failure).not.toHaveBeenCalled();
      if (!content || !('elements' in content)) throw new Error('Expected retained original draft');
      expect(content.relationshipPresentation).toBeUndefined();
      expect(content.elements.map(({ id }) => id)).toEqual(native.map(({ id }) => id));
      expect(content.qualityDiagnostics).toContainEqual(expect.stringMatching(/^Missing adopted native diagram:/u));
      if (reason === 'occupied') expect(content.elements[0]).toMatchObject(native[0]!);
    });

  it('retains an adopted caption and avoids an existing native owner namespace without renaming authored elements', async () => {
    const native = { ...ownedBody, id: `${page.id}-planned-diagram-node-observe` };
    const content = await generateSceneContent({ ...ownedOutline, visualIntent: { ...ownedOutline.visualIntent!,
      diagram: { ...ownedPlan, annotation: '先观察，再比较证据。' } } }, async () => JSON.stringify({ elements: [native] }), ownedOptions);
    if (!content || !('elements' in content)) throw new Error('Expected complete adopted diagram');
    expect(content.elements.find((element) => element.id === native.id)).toBeDefined();
    const region = content.relationshipPresentation!.regions[0]!;
    expect(region.id).toBe(`${page.id}-planned-diagram-2`);
    expect(content.elements.find((element) => element.id === `${region.id}-annotation`)).toMatchObject({
      type: 'text', content: expect.stringContaining('先观察，再比较证据。') });
    expect(content.qualityDiagnostics ?? []).toEqual([]);
  });

  it('allows an existing short native id that is a prefix of the host namespace', async () => {
    const content = await generateSceneContent(ownedOutline, async () => JSON.stringify({ elements: [{ ...ownedBody, id: page.id }] }), ownedOptions);
    if (!content || !('elements' in content)) throw new Error('Expected the adopted graph without an id allocation loop');
    expect(content.elements.find((element) => element.id === page.id)).toBeDefined();
    expect(content.relationshipPresentation!.regions[0]!.id).toBe(`${page.id}-planned-diagram`);
    expect(content.qualityDiagnostics ?? []).toEqual([]);
  });

  it.each([
    { label: 'native7 without a catalog', options: { ...ownedOptions, authoringContent: undefined } },
    { label: 'component references without the restored native contract', options: { ...ownedOptions, nativeDesignBaseline: undefined } },
  ])('keeps the historical omitted-component behavior for $label', async ({ options }) => {
    const content = await generateSceneContent(ownedOutline, async () => JSON.stringify({ elements: [{ ...ownedBody,
      content: '<p style="font-size:18px">采用的解释内容</p>' }] }), options);
    if (!content || !('elements' in content)) throw new Error('Expected historical native draft');
    expect(content.relationshipPresentation).toBeUndefined();
    expect(content.elements).toHaveLength(1);
    expect(content.qualityDiagnostics ?? []).not.toContainEqual(expect.stringMatching(/^Missing adopted native diagram:/u));
  });

  it('measures the heading before reserving space and reuses a saved response above fixed peer content', async () => {
    const plan = { topology: 'graph' as const,
      nodes: ['状态甲', '动作甲', '状态乙', '动作乙', '延迟反馈'].map((label, index) => ({ id: `n${index}`, label })),
      edges: Array.from({ length: 4 }, (_, index) => ({ from: `n${index}`, to: `n${index + 1}` })) };
    const outline = { ...page, title: '状态与动作的完整顺序', visualIntent: { representation: 'native-diagram' as const,
      observationGoal: '观察全部状态动作与延迟反馈。', diagram: plan } };
    const native = [{ id: 'title', type: 'text', left: 60, top: 50, width: 880, height: 56,
      content: '<p style="font-size:24px">状态与动作的完整顺序</p>' },
    { id: 'left-explanation', type: 'text', left: 60, top: 110, width: 430, height: 398,
      content: '<p style="font-size:16px">保留左列解释、案例及全部必要条件。</p>' },
    { id: 'peer-panel', type: 'shape', left: 510, top: 438, width: 440, height: 72, fill: '#EFF6FF',
      path: 'M0 0H1V1H0Z', viewBox: [1, 1], fixedRatio: false },
    { id: 'peer-text', type: 'text', left: 520, top: 440, width: 420, height: 68,
      content: '<p style="font-size:16px">独立形式化解释保持原位。</p>' }];
    const ai = vi.fn<AICallFn>(async (_system, prompt) => {
      const reserved = JSON.parse(prompt.match(/HOST_RESERVED_DIAGRAM_RECTANGLE: (\{[^\n]*\})/u)![1]);
      expect(reserved.top).toBe(126); // 50 + measured 68px heading + 8px gap.
      expect(reserved.height).toBeGreaterThan(280);
      return JSON.stringify({ elements: native, components: [{ type: 'diagram', left: 510, top: 150,
        width: 440, height: 280, ...plan }] });
    });
    const failure = vi.fn();
    const result = await generateSceneContent(outline, ai, { componentAuthoring: true, preserveNativeComposition: true,
      nativeDesignBaseline: '4615a98d', textMeasure: measure, onFailure: failure });
    expect(ai).toHaveBeenCalledOnce(); expect(failure).not.toHaveBeenCalled();
    if (!result || !('elements' in result)) throw new Error('Expected complete native graph');
    for (const peer of native) expect(result.elements.find((element) => element.id === peer.id)).toMatchObject(peer);
    const nodes = result.elements.filter((element): element is PPTShapeElement => element.type === 'shape' && element.id.includes('-node-'));
    expect(nodes).toHaveLength(5);
    expect(nodes.every((node) => node.left >= 510 && node.left + node.width <= 950
      && node.top >= 114 && node.top + node.height <= 430 && node.text?.content.includes('font-size:18px'))).toBe(true);
    const lines = result.elements.filter((element): element is PPTLineElement => element.type === 'line');
    expect(lines).toHaveLength(4);
    for (const line of lines) expect(Math.hypot(line.end[0] - line.start[0], line.end[1] - line.start[1]) - 4.5).toBeGreaterThanOrEqual(9 - 0.001);
    expect(result.relationshipPresentation!.regions[0]!.frames).toHaveLength(1);
    expect(result.qualityDiagnostics ?? []).toEqual([]);
  });

  // This comparison lays out the dense graph in both the generation path and the reference compiler.
  it.each([
    { label: 'adopted narrow side', placement: { kind: 'media-side' as const, width: 328 }, expectedWidth: 320 },
    { label: 'adopted full-width stacked', placement: { kind: 'media-stacked' as const, width: 900 }, expectedWidth: 900 },
    { label: 'legacy default side', placement: undefined, expectedWidth: 440 },
  ])('uses the same measured reservation in prompt and compilation for $label', async ({ placement, expectedWidth }) => {
    const plan = { topology: 'graph' as const,
      nodes: [{ id: 's1', label: '状态 s1' }, { id: 'a1', label: '动作 a1' }, { id: 's2', label: '状态 s2' },
        { id: 'a2', label: '动作 a2' }, { id: 'fb', label: '延迟反馈' }],
      edges: [{ from: 's1', to: 'a1' }, { from: 'a1', to: 's2', label: '改写状态' }, { from: 's2', to: 'a2' },
        { from: 'a2', to: 'fb', label: '末端评价' }, { from: 'fb', to: 'a1', label: '信用分配' },
        { from: 'fb', to: 'a2', label: '信用分配' }] };
    const outline = { ...page, visualIntent: { representation: 'native-diagram' as const,
      observationGoal: '观察全部状态与真实反馈', diagram: plan } };
    let reserved!: { left: number; top: number; width: number; height: number };
    const ai = vi.fn<AICallFn>(async (_system, prompt) => {
      reserved = JSON.parse(prompt.match(/HOST_RESERVED_DIAGRAM_RECTANGLE: (\{[^\n]*\})/u)![1]);
      expect(reserved.width).toBe(expectedWidth);
      if (placement?.kind === 'media-stacked') {
        expect(reserved.top + reserved.height).toBe(512.5);
        expect(reserved.left + reserved.width / 2).toBe(500);
      } else {
        expect(reserved.top).toBe(126);
        if (placement) {
          expect(reserved.left + reserved.width / 2).toBe(950 - placement.width / 2);
          expect(reserved.left - 50 - 12).toBeGreaterThanOrEqual(560);
        } else expect(reserved.left).toBe(510);
      }
      // The author cannot overwrite a measured composition with a preferred
      // wider component, even when that original rectangle would itself fit.
      return JSON.stringify({ elements: [], components: [{ type: 'diagram', id: 'bound-graph',
        left: 50, top: 140, width: 900, height: 200, ...plan }] });
    });
    const result = await generateSceneContent(outline, ai, { componentAuthoring: true, preserveNativeComposition: true,
      nativeDesignBaseline: '4615a98d', nativeDiagramPlacement: placement, textMeasure: measure });
    expect(ai).toHaveBeenCalledOnce();
    if (!result || !('elements' in result)) throw new Error('Expected complete measured graph');
    const expected = await compileMeasuredDiagramComponent({ ...plan, ...reserved, type: 'diagram', id: result.relationshipPresentation!.regions[0]!.id }, measure,
      { nodeFontSize: 18, preserveNativeComposition: true, onPresentation: () => {} });
    const geometry = (elements: typeof expected) => elements.map((element) => ({ id: element.id, type: element.type,
      left: element.left, top: element.top, width: element.width,
      ...('height' in element ? { height: element.height } : { start: element.start, end: element.end, cubic: element.cubic }) }));
    expect(geometry(result.elements)).toEqual(geometry(expected));
    expect(result.relationshipPresentation!.regions[0]!.nodes).toEqual(plan.nodes);
    expect(result.relationshipPresentation!.regions[0]!.edges.map(({ id: _id, ...edge }) => edge)).toEqual(plan.edges);
    expect(result.relationshipPresentation!.regions[0]!.frames).toHaveLength(1);
    expect(result.relationshipPresentation!.validation).toBeUndefined();
    expect(result.qualityDiagnostics ?? []).toEqual([]);
  }, 15_000);

  it('diagnoses an adopted width with no measured graph instead of silently reserving the legacy 440px column', async () => {
    const plan = { topology: 'graph' as const, nodes: [{ id: 'a', label: '观察' }, { id: 'b', label: '结论' }],
      edges: [{ from: 'a', to: 'b' }] };
    const ai = vi.fn<AICallFn>(async (_system, prompt) => {
      expect(prompt).not.toContain('HOST_RESERVED_DIAGRAM_RECTANGLE:');
      return JSON.stringify({ elements: [], components: [{ type: 'diagram', id: 'retained-graph', left: 50, top: 140,
        width: 900, height: 200, ...plan }] });
    });
    const result = await generateSceneContent({ ...page, visualIntent: { representation: 'native-diagram',
      observationGoal: '保留完整关系', diagram: plan } }, ai, { componentAuthoring: true, preserveNativeComposition: true,
      nativeDesignBaseline: '4615a98d', nativeDiagramPlacement: { kind: 'media-side', width: 100 }, textMeasure: measure });
    expect(ai).toHaveBeenCalledOnce();
    if (!result || !('elements' in result)) throw new Error('Expected retained editable graph');
    expect(result.qualityDiagnostics).toContainEqual(expect.stringContaining('media-side/100px has no feasible measured rectangle'));
    expect(result.relationshipPresentation!.regions[0]!.nodes).toEqual(plan.nodes);
    expect(result.relationshipPresentation!.regions[0]!.edges).toHaveLength(1);
    expect(result.relationshipPresentation!.regions[0]!.frames).toHaveLength(1);
  });

  it('uses a complete wrapped heading height for the same allocation and reservation', async () => {
    const title = '完整标题依据实际字体换行并为下方关系图保留准确空间'.repeat(2);
    const plan = { topology: 'graph' as const, nodes: ['观察', '解释', '应用'].map((label, index) => ({ id: `n${index}`, label })),
      edges: [{ from: 'n0', to: 'n1' }, { from: 'n1', to: 'n2' }] };
    let expectedTop = 0;
    const measured: TextMeasure = async (input) => {
      const original = await measure(input);
      const count = input.text === title ? Math.ceil(original.naturalWidth / (input.width - input.padding * 2)) : 1;
      const value = { ...original, height: input.padding * 2 + count * input.fontSize * input.lineHeight,
        lines: Array.from({ length: count }, () => input.text) };
      if (input.text === title) expectedTop = 50 + Math.ceil(value.height) + 8;
      return value;
    };
    const ai = vi.fn<AICallFn>(async (_system, prompt) => {
      const reserved = JSON.parse(prompt.match(/HOST_RESERVED_DIAGRAM_RECTANGLE: (\{[^\n]*\})/u)![1]);
      expect(expectedTop).toBeGreaterThan(140);
      expect(reserved.top).toBe(expectedTop);
      expect(reserved.top + reserved.height).toBeLessThanOrEqual(512.5);
      return JSON.stringify({ elements: [], components: [{ type: 'diagram', ...reserved, ...plan }] });
    });
    const result = await generateSceneContent({ ...page, title,
      visualIntent: { representation: 'native-diagram', observationGoal: '观察真实顺序。', diagram: plan } }, ai,
    { componentAuthoring: true, preserveNativeComposition: true, nativeDesignBaseline: '4615a98d', textMeasure: measured });
    expect(ai).toHaveBeenCalledOnce();
    expect(result).not.toBeNull();
    expect(result && 'elements' in result ? result.qualityDiagnostics ?? [] : []).toEqual([]);
  });

  it.each(['fixed-horizontal', 'host-selected'] as const)(
    'uses the measured region when a model prefers vertical geometry (%s)', async (placement) => {
    const plan = { topology: 'graph' as const,
      nodes: [{ id: 's1', label: '状态s1' }, { id: 'a1', label: '动作a1' }, { id: 's2', label: '状态s2' },
        { id: 'a2', label: '动作a2' }, { id: 'result', label: '最终结果R' }],
      edges: [{ from: 's1', to: 'a1', label: '本轮决策' }, { from: 'a1', to: 's2', label: '行动改变状态' },
        { from: 's2', to: 'a2', label: '下一轮决策' }, { from: 'a2', to: 'result', label: '多步后兑现' },
        { from: 'result', to: 'a1', label: '信用分配' }, { from: 'result', to: 'a2', label: '信用分配' }] };
    const outline = { ...page, visualIntent: { representation: 'native-diagram' as const,
      observationGoal: '沿状态与动作主链理解两条信用分配反馈', diagram: plan } };
    let reserved: { left: number; top: number; width: number; height: number } | undefined;
    const ai = vi.fn(async (_system: string, prompt: string) => {
      expect(prompt).toContain('HOST_RESERVED_DIAGRAM_RECTANGLE');
      reserved = JSON.parse(prompt.match(/HOST_RESERVED_DIAGRAM_RECTANGLE: (\{[^\n]*\})/u)![1]);
      if (placement === 'fixed-horizontal') {
        expect(reserved!.width).toBe(900);
        expect(reserved!.height).toBeGreaterThan(0);
        expect(reserved!.height).toBeLessThanOrEqual(280);
      }
      expect(reserved!.top).toBeGreaterThanOrEqual(126);
      expect(reserved!.left + reserved!.width).toBeLessThanOrEqual(950);
      expect(reserved!.top + reserved!.height).toBeLessThanOrEqual(512.5);
      return JSON.stringify({ elements: [], components: [{ type: 'diagram', id: 'author-preferred-vertical',
        left: 60, top: 180, width: 430, height: 166, orientation: 'vertical' }] });
    });
    const failure = vi.fn();
    const result = await generateSceneContent(outline, ai, { componentAuthoring: true, preserveNativeComposition: true,
      nativeDesignBaseline: '4615a98d', textMeasure: measure, onFailure: failure,
      ...(placement === 'fixed-horizontal' ? { nativeDiagramPlacement: { kind: 'media-stacked' as const, width: 900 } } : {}) });
    expect(failure).not.toHaveBeenCalled();
    expect(ai).toHaveBeenCalledOnce();
    if (!result || !('elements' in result)) throw new Error('Expected the complete measured graph');
    const nodes = result.elements.filter((element): element is PPTShapeElement => element.type === 'shape' && element.id.includes('-node-'));
    expect(nodes.map((node) => node.text?.content.replace(/<[^>]+>/gu, ''))).toEqual(plan.nodes.map((node) => node.label));
    if (placement === 'fixed-horizontal') expect(new Set(nodes.map((node) => node.top)).size).toBe(1);
    const visibleBoxes = result.elements.filter((element): element is PPTShapeElement | PPTTextElement =>
      element.type === 'shape' || element.type === 'text');
    for (const element of visibleBoxes) {
      expect(element.left).toBeGreaterThanOrEqual(reserved!.left - 0.001);
      expect(element.top).toBeGreaterThanOrEqual(reserved!.top - 0.001);
      expect(element.left + element.width).toBeLessThanOrEqual(reserved!.left + reserved!.width + 0.001);
      expect(element.top + element.height).toBeLessThanOrEqual(reserved!.top + reserved!.height + 0.001);
    }
    expect(result.elements.filter((element) => element.type === 'line')).toHaveLength(plan.edges.length);
    const region = result.relationshipPresentation!.regions[0]!;
    expect(region.frames).toHaveLength(1);
    expect(region.edges.map(({ id: _id, ...edge }) => edge)).toEqual(plan.edges);
    expect(result.qualityDiagnostics ?? []).toEqual([]);
    for (const node of plan.nodes) expect(result.contentBindings).toContainEqual({
      sourceContentId: `diagram-node:${node.id}`, elementId: `first-pass-component-0-node-${node.id}` });
  }, 15_000);

  it('continues with all original graph content and a true review marker when every measured layout candidate is too small', async () => {
    const failure = vi.fn();
    const oversized = { topology: 'graph' as const,
      nodes: [{ id: 'huge-start', label: '原始观察资料和必要条件'.repeat(60) },
        { id: 'huge-end', label: '完整分析过程和真实结果'.repeat(60) }],
      edges: [{ from: 'huge-start', to: 'huge-end', label: '基于全部真实证据' }] };
    const measured: TextMeasure = ({ text, width, fontSize, padding, lineHeight }) => {
      const capacity = Math.max(1, Math.floor((width - padding * 2) / fontSize));
      const lines = text.split('\n').flatMap((line) => line.match(new RegExp(`.{1,${capacity}}`, 'gu')) ?? ['']);
      return { naturalWidth: [...text].length * fontSize, height: padding * 2 + lines.length * fontSize * lineHeight, lines };
    };
    const ai = vi.fn().mockResolvedValue(JSON.stringify({ components: [
      { kind: 'diagram', left: 60, top: 154, width: 880, height: 110, ...oversized },
    ] }));
    const content = await generateSceneContent(page, ai, { componentAuthoring: true, slideAuthoring: 'native',
      preserveNativeComposition: true, retainDiagramDraftOnAllocationFailure: true, textMeasure: measured, onFailure: failure });
    expect(failure).not.toHaveBeenCalled();
    expect(ai).toHaveBeenCalledOnce();
    if (!content || !('elements' in content)) throw new Error('Expected complete review draft');
    expect(content.relationshipPresentation!.validation?.status).toBe('needs-review');
    expect(content.qualityDiagnostics).toEqual(expect.arrayContaining([expect.stringContaining('without a fit claim')]));
    expect(content.relationshipPresentation!.regions[0]!.nodes).toEqual(oversized.nodes);
    expect(content.relationshipPresentation!.regions[0]!.edges).toEqual([expect.objectContaining(oversized.edges[0])]);
    expect(content).not.toHaveProperty('continuationPages');
    for (const node of oversized.nodes) expect(content.elements.some((element) => element.type === 'shape'
      && element.text?.content.includes(node.label))).toBe(true);
  });

  it('keeps a later diagram review marker when an earlier diagram compiled with a verified native allocation', async () => {
    const failure = vi.fn();
    const measured: TextMeasure = ({ text, width, fontSize, padding, lineHeight }) => {
      const capacity = Math.max(1, Math.floor((width - padding * 2) / fontSize));
      const lines = text.split('\n').flatMap((line) => line.match(new RegExp(`.{1,${capacity}}`, 'gu')) ?? ['']);
      return { naturalWidth: [...text].length * fontSize, height: padding * 2 + lines.length * fontSize * lineHeight, lines };
    };
    const ai = vi.fn().mockResolvedValue(JSON.stringify({ components: [
      { kind: 'diagram', topology: 'graph', left: 60, top: 154, width: 320, height: 100,
        nodes: [{ id: 'before', label: '观察' }, { id: 'after', label: '比较' }], edges: [{ from: 'before', to: 'after' }] },
      { kind: 'diagram', topology: 'graph', left: 60, top: 300, width: 880, height: 110,
        nodes: [{ id: 'huge-start', label: '全部真实观察资料'.repeat(40) },
          { id: 'huge-end', label: '必要条件和原始结论'.repeat(40) }],
        edges: [{ from: 'huge-start', to: 'huge-end', label: '真实关系' }] },
    ] }));
    const content = await generateSceneContent(page, ai, { componentAuthoring: true, slideAuthoring: 'native',
      preserveNativeComposition: true, retainDiagramDraftOnAllocationFailure: true, textMeasure: measured, onFailure: failure });
    expect(failure).not.toHaveBeenCalled();
    if (!content || !('elements' in content)) throw new Error('Expected both complete graph drafts');
    expect(content.relationshipPresentation!.regions).toHaveLength(2);
    expect(content.relationshipPresentation!.regions[0]!.mode).toBe('diagram');
    expect(content.relationshipPresentation!.validation).toMatchObject({ status: 'needs-review',
      diagnostics: expect.arrayContaining([expect.stringContaining('without a fit claim')]) });
    expect(content.elements.find((element) => element.id === 'first-pass-component-0-node-before'))
      .toMatchObject({ type: 'shape', text: { content: expect.stringContaining('观察') } });
    expect(ai).toHaveBeenCalledOnce();
  });

  it('recognizes only complete published historical contracts whose old rectangles remain feasible', () => {
    const outline = { ...page, visualIntent: { representation: 'native-diagram' as const, observationGoal: '原关系', diagram: branch } };
    const wrap = (choices: Array<{ width: number; height: number }>) => `complete source\n${restoredComponentAuthoringContract(outline, choices).user}\nfull manuscript`;
    const current = wrap([{ width: 900, height: 160 }, { width: 700, height: 160 }, { width: 600, height: 200 }, { width: 440, height: 280 }]);
    const previous = wrap([{ width: 900, height: 240 }, { width: 700, height: 240 }, { width: 600, height: 280 }]);
    expect(isPreviousMeasuredDiagramPrompt(outline, current, previous)).toBe(true);
    // Empty historical advice is recognized only as a stored complete typed
    // contract; no new empty request identity is inferred by prefix recovery.
    expect(isPreviousMeasuredDiagramPrompt(outline, current, wrap([]))).toBe(true);
    expect(isPreviousMeasuredDiagramPrompt(outline, wrap([]), current)).toBe(false);
    expect(previousMeasuredDiagramPrefixPrompts(outline, current)).not.toContain(wrap([]));
    for (const candidate of [previous + 'changed source', previous.replace('complete source', 'other source'),
      previous.replace('Choose one complete', 'Choose anything'), previous + previous, current,
      wrap([{ width: 600, height: 150 }]), wrap([{ width: 700, height: 240 }, { width: 10, height: 10 }]),
      wrap([{ width: 900, height: 240 }, { width: 900, height: 240 }]),
      wrap(Array.from({ length: 9 }, (_, i) => ({ width: 900 - i, height: 240 })))]) {
      expect(isPreviousMeasuredDiagramPrompt(outline, current, candidate)).toBe(false);
    }
    expect(isPreviousMeasuredDiagramPrompt({ ...outline, visualIntent: { ...outline.visualIntent,
      diagram: { ...branch, nodes: branch.nodes.map(node => ({ ...node, label: node.label + 'changed' })) } } }, current, previous)).toBe(false);
  });
  it('reconstructs only bounded exact published nonempty feasible-candidate prefixes', () => {
    const outline = { ...page, visualIntent: { representation: 'native-diagram' as const, observationGoal: '原关系', diagram: branch } };
    const choices = [{ width: 900, height: 360 }, { width: 700, height: 360 }, { width: 600, height: 360 }];
    const wrap = (contract: string) => `original complete source\n${contract}\nimmutable narration`;
    const current = wrap(restoredComponentAuthoringContract(outline, choices).user);
    expect(previousMeasuredDiagramPrefixPrompts(outline, current)).toEqual([
      wrap(restoredComponentAuthoringContract(outline, choices.slice(0, 2)).user),
      wrap(restoredComponentAuthoringContract(outline, choices.slice(0, 1)).user),
    ]);
    // Never infer other rectangles, reorder choices, or strip arbitrary text.
    expect(previousMeasuredDiagramPrefixPrompts(outline, current)).not.toContain(
      wrap(restoredComponentAuthoringContract(outline, [choices[1]!]).user));
    expect(previousMeasuredDiagramPrefixPrompts(outline, current + current)).toEqual([]);
    expect(previousMeasuredDiagramPrefixPrompts(outline, current.replace('Choose one complete', 'Choose anything'))).toEqual([]);
    expect(previousMeasuredDiagramPrefixPrompts({ ...outline, visualIntent: { ...outline.visualIntent,
      diagram: { ...branch, nodes: branch.nodes.map(node => ({ ...node, label: node.label + 'changed' })) } } }, current)).toEqual([]);
    for (const bad of [[], [choices[0]!], Array.from({ length: 9 }, (_, i) => ({ width: 900 - i, height: 360 })),
      [choices[0]!, choices[0]!], [{ width: -1, height: 360 }, choices[1]!]]) {
      expect(previousMeasuredDiagramPrefixPrompts(outline, wrap(restoredComponentAuthoringContract(outline, bad).user))).toEqual([]);
    }
  });
  it('reconstructs only the former empty-allocation advice for a valid converging branch', () => {
    const outline: SceneOutline = { ...page, visualIntent: { representation: 'native-diagram',
      observationGoal: '两条光路穿过共同小孔', diagram: convergingBranch } };
    const wrap = (advice: string) => `原始来源和页面范围\n${advice}\n已确认完整讲稿`;
    const current = wrap(restoredComponentAuthoringContract(outline, [{ width: 880, height: 330 }]).user);
    const previous = wrap(restoredComponentAuthoringContract(outline).user);
    const before = structuredClone(outline);
    expect(previousUnmeasuredDiagramPrompt(outline, current)).toBe(previous);
    expect(previous).toBe(current.replace('before an optional selected annotation: [{"width":880,"height":330}]',
      'before an optional selected annotation: []'));
    expect(outline).toEqual(before);
    expect(previousUnmeasuredDiagramPrompt(outline, previous)).toBeNull();
    expect(previousUnmeasuredDiagramPrompt(outline, current + current)).toBeNull();
    expect(previousUnmeasuredDiagramPrompt(outline, current.replace('Choose one complete', 'Use any'))).toBeNull();
    expect(previousUnmeasuredDiagramPrompt({ ...outline, visualIntent: { ...outline.visualIntent!,
      diagram: { ...convergingBranch, nodes: convergingBranch.nodes.map((node, index) => index === 0
        ? { ...node, label: '另一物体' } : node) } } }, current)).toBeNull();
  });

  it.each([
    ['unknown endpoint', { ...convergingBranch, edges: [...convergingBranch.edges, { from: 'top', to: 'unknown' }] }],
    ['duplicate node', { ...convergingBranch, nodes: [...convergingBranch.nodes, convergingBranch.nodes[0]!] }],
    ['duplicate edge', { ...convergingBranch, edges: [...convergingBranch.edges, convergingBranch.edges[0]!] }],
    ['isolated node', { ...convergingBranch, nodes: [...convergingBranch.nodes, { id: 'isolated', label: '孤立' }] }],
    ['disconnected chains', { topology: 'branch' as const,
      nodes: [{ id: 'a', label: '甲' }, { id: 'b', label: '乙' }, { id: 'c', label: '丙' }, { id: 'd', label: '丁' }],
      edges: [{ from: 'a', to: 'b' }, { from: 'c', to: 'd' }] }],
    ['cycle with two roots', { ...convergingBranch, edges: [...convergingBranch.edges, { from: 'screen-bottom', to: 'hole' }] }],
    ['self edge', { ...convergingBranch, edges: [...convergingBranch.edges, { from: 'top', to: 'top' }] }],
    ['single-root branch', branch],
    ['multi-root sequence', { ...convergingBranch, topology: 'sequence' as const }],
  ])('does not reconstruct empty-allocation requests for %s', (_name, diagram) => {
    const outline: SceneOutline = { ...page, visualIntent: { representation: 'native-diagram', observationGoal: '保留真实拓扑', diagram } };
    const prompt = restoredComponentAuthoringContract(outline, [{ width: 880, height: 330 }]).user;
    expect(previousUnmeasuredDiagramPrompt(outline, prompt)).toBeNull();
  });

  it('replays an authoritative explicit fork mislabeled sequence without adding a sibling transition', async () => {
    const plan = { topology: 'sequence' as const,
      nodes: [{ id: 'wet', label: '湿布或水迹' }, { id: 'dry', label: '水迹变小、湿布变干' }, { id: 'vapor', label: '看不见的水蒸气进入空气' }],
      edges: [{ from: 'wet', to: 'dry', label: '可观察变化' }, { from: 'wet', to: 'vapor', label: '水没有消失' }] };
    const outline = { ...page, visualIntent: { representation: 'native-diagram' as const,
      observationGoal: '观察变化与水的去向分别由湿布证据支持', diagram: plan } };
    const external = { id: 'explanation', type: 'text', left: 690, top: 258, width: 230, height: 103,
      content: '<p style="font-size:18px">水没有消失，而是变成看不见的水蒸气进入空气，这个过程叫蒸发。</p>' };
    const response = JSON.stringify({ elements: [external], components: [{ type: 'diagram', id: 'evidence',
      left: 60, top: 190, width: 590, height: 250, ...plan }] });
    const before = structuredClone(outline), ai = vi.fn<AICallFn>(async () => response), failure = vi.fn();
    const result = await generateSceneContent(outline, ai, { componentAuthoring: true, preserveNativeComposition: true,
      nativeDesignBaseline: '4615a98d', textMeasure: measure, onFailure: failure });
    expect(failure).not.toHaveBeenCalled();
    if (!result || !('elements' in result)) throw new Error('Expected the saved explicit branch to compile');
    expect(result.elements.find((element) => element.id === external.id)).toMatchObject(external);
    expect(result.elements.filter((element) => element.type === 'line')).toHaveLength(2);
    const nodes = result.elements.filter((element) => element.type === 'shape' && element.id.includes('-node-'));
    expect(nodes.map((node) => node.type === 'shape' ? node.text?.content.replace(/<[^>]+>/gu, '') : '')).toEqual(plan.nodes.map((node) => node.label));
    for (const node of plan.nodes) expect(result.contentBindings).toContainEqual({
      sourceContentId: `diagram-node:${node.id}`, elementId: `first-pass-component-0-node-${node.id}` });
    expect(result.qualityDiagnostics).toContainEqual(expect.stringContaining('图示类型误标已归一'));
    expect(outline).toEqual(before);
    expect(ai).toHaveBeenCalledOnce();
    await expect(ai.mock.results[0]!.value).resolves.toBe(response);
    const currentPrompt = ai.mock.calls[0]![1];
    const previousPrompt = previousUnmeasuredDiagramPrompt(outline, currentPrompt);
    // A newly reserved first-pass rectangle is a new request identity. Exact
    // legacy allocation recovery above remains covered on the old contract.
    expect(previousPrompt).toBeNull();
    expect(currentPrompt).toContain('HOST_RESERVED_DIAGRAM_RECTANGLE');
    expect(currentPrompt).not.toContain('before an optional selected annotation: []');
    expect(previousUnmeasuredDiagramPrompt(outline, currentPrompt + currentPrompt)).toBeNull();
    expect(previousUnmeasuredDiagramPrompt({ ...outline, visualIntent: { ...outline.visualIntent,
      diagram: { ...plan, topology: 'branch' } } }, currentPrompt)).toBeNull();
    expect(previousUnmeasuredDiagramPrompt({ ...outline, visualIntent: { ...outline.visualIntent,
      diagram: { ...plan, edges: [...plan.edges, { from: 'dry', to: 'vapor', label: 'real sequence' }] } } }, currentPrompt)).toBeNull();
  });

  it.each([false, true])('keeps the historical source-caption selection for restored pages (body catalog: %s)', async (catalog) => {
    const plan = { ...branch, annotation: '完整解释的原文证据，不必重复成为图内大段文字。' };
    const outline = { ...page, visualIntent: { representation: 'native-diagram' as const,
      observationGoal: '完整分支及条件', diagram: plan } };
    const ai = vi.fn<AICallFn>(async () => JSON.stringify({ elements: [{ id: 'explanation', type: 'text',
      left: 60, top: 110, width: 880, height: 24, content: '<p style="font-size:18px">相容与冲突带来不同路径</p>',
      ...(catalog ? { contentRef: 'explanation' } : {}) }],
    components: [{ type: 'diagram', id: 'relationship', left: 60, top: 120, width: 420, height: 350 }] }));
    const result = await generateSceneContent(outline, ai, { componentAuthoring: true,
      preserveNativeComposition: true, nativeDesignBaseline: '4615a98d', textMeasure: measure,
      ...(catalog ? { authoringContent: [{ id: 'explanation', text: '相容与冲突带来不同路径' }] } : {}) });
    if (!result || !('elements' in result)) throw new Error('Expected usable restored native page');
    expect(ai).toHaveBeenCalledOnce();
    expect(result.elements.filter((element) => element.id.includes('-node-'))).toHaveLength(branch.nodes.length);
    expect(result.elements.filter((element) => element.type === 'line')).toHaveLength(branch.edges.length);
    const caption = result.elements.find((element) => element.id === 'explanation');
    expect(caption?.type === 'text' ? caption.content.replace(/<[^>]+>/gu, '') : '').toBe('相容与冲突带来不同路径');
    expect(JSON.stringify(result.elements)).not.toContain(plan.annotation);
    expect(ai.mock.calls[0]?.[1]).toContain(plan.annotation);
    expect(outline.visualIntent.diagram).toEqual(plan);
    // Keeping the caption does not license an overflowing review grid when
    // the same complete graph receives an insufficient local allocation.
    await expect(compileMeasuredDiagramComponent({ ...branch, type: 'diagram', id: 'too-short',
      left: 60, top: 120, width: 420, height: 300, annotation: '相容与冲突带来不同路径' }, measure,
    { nodeFontSize: 18, preserveNativeComposition: true })).rejects.toBeInstanceOf(DiagramAllocationError);
  });

  it('compiles the same narrow seven-step response once while retaining the authored right-hand explanations', async () => {
    const plan = { topology: 'sequence' as const, nodes: stages.map((label, index) => ({ id: `step${index + 1}`, label })),
      edges: stages.slice(1).map((_, index) => ({ from: `step${index + 1}`, to: `step${index + 2}` })) };
    const outline = { ...page, visualIntent: { representation: 'native-diagram' as const,
      observationGoal: '七步完整顺序', diagram: plan } };
    const external = [
      { id: 'title', type: 'text', left: 60, top: 50, width: 880, height: 64,
        content: '<p style="font-size:28px">建构主义学习环境下的七步教学设计步骤</p>' },
      ...stages.map((label, index) => ({ id: `row${index + 1}`, type: 'text', left: 273, top: 180 + 47 * index,
        width: 661, height: 46, content: `<p style="font-size:16px">${index + 1} ${label}：保留原稿对应解释。</p>` })),
    ];
    const response = JSON.stringify({ elements: external,
      components: [{ type: 'diagram', id: 'seven', left: 60, top: 180, width: 185, height: 332, ...plan }] });
    const ai = vi.fn<AICallFn>(async () => response);
    const result = await generateSceneContent(outline, ai, { componentAuthoring: true, preserveNativeComposition: true,
      nativeDesignBaseline: '4615a98d', textMeasure: measure });
    if (!result || !('elements' in result)) throw new Error('Expected a locally measured native diagram');
    expect(ai).toHaveBeenCalledOnce();
    for (const element of external) expect(result.elements.find((current) => current.id === element.id)).toMatchObject(element);
    const nodes = result.elements.filter((element) => element.type === 'shape' && element.id.includes('-node-'));
    expect(nodes.map((node) => node.type === 'shape' ? node.text?.content.replace(/<[^>]+>/gu, '') : '')).toEqual(stages);
    expect(nodes.every((node) => node.type === 'shape' && node.height === 42.5
      && node.top >= 50 && node.top + node.height <= 512.5)).toBe(true);
    expect(result.elements.filter((element) => element.type === 'line')).toHaveLength(6);
    expect(outline.visualIntent.diagram).toEqual(plan);
  });

  it.each([
    { allocation: 'saved narrow', left: 60, top: 180, width: 400, height: 330, includeDetails: true },
    { allocation: 'complete measured', left: 50, top: 140, width: 900, height: 372.5, includeDetails: false },
  ])('replays a five-step process with two feedback paths in its $allocation region using one response', async ({ allocation: _allocation, includeDetails, ...rect }) => {
    // Minimal public teaching content from the failed authoring response. Both
    // returns are real relationships; neither may be removed to make it fit.
    const plan = { topology: 'sequence' as const,
      nodes: [{ id: 'scope', label: '确定领域与模式' }, { id: 'extract', label: '采集并抽取实体与关系' },
        { id: 'align', label: '实体对齐与融合' }, { id: 'validate', label: '质量校验' }, { id: 'store', label: '存储并持续更新' }],
      edges: [{ from: 'scope', to: 'extract' }, { from: 'extract', to: 'align' }, { from: 'align', to: 'validate' },
        { from: 'validate', to: 'store' }, { from: 'validate', to: 'extract', label: '发现问题时返回修正' },
        { from: 'validate', to: 'scope', label: '必要时修改模式' }] };
    const outline = { ...page, title: '知识图谱的构建是一条可检查的流程', visualIntent: {
      representation: 'native-diagram' as const, observationGoal: '检查五个构建环节及质量校验的两条修正路径', diagram: plan } };
    const external = [
      { id: 'title', type: 'text', left: 60, top: 50, width: 880, height: 64,
        content: '<p style="font-size:28px;font-weight:bold;color:#1E3A8A">知识图谱的构建是一条可检查的流程</p>' },
      ...(includeDetails ? [{ id: 'detail_list', type: 'text', left: 60, top: 238, width: 400, height: 142,
        content: '<p style="font-size:16px;color:#334155"><strong>① 定范围</strong> → 实体类型、关系类型与约束</p><p style="font-size:16px;color:#334155"><strong>② 采集数据</strong> → 抽取实体与关系</p><p style="font-size:16px;color:#334155"><strong>③ 对齐融合</strong> → 合并同一对象的不同名称</p><p style="font-size:16px;color:#334155"><strong>④ 质量校验</strong> → 事实来源、模式约束、实体重复</p><p style="font-size:16px;color:#334155"><strong>⑤ 存入图数据库</strong> → 使用中持续更新</p>' }] : []),
    ];
    const response = JSON.stringify({ elements: external,
      components: [{ type: 'diagram', id: 'kg_build_process', ...rect, ...plan,
        accentColor: '#1E40AF', nodeFill: '#EFF6FF', textColor: '#1E293B' }] });
    const before = structuredClone(outline), ai = vi.fn<AICallFn>(async () => response), failure = vi.fn();
    const result = await generateSceneContent(outline, ai, { componentAuthoring: true, preserveNativeComposition: true,
      nativeDesignBaseline: '4615a98d', textMeasure: measure, onFailure: failure });
    expect(ai).toHaveBeenCalledOnce();
    await expect(ai.mock.results[0]!.value).resolves.toBe(response);
    expect(failure).not.toHaveBeenCalled();
    if (!result || !('elements' in result)) throw new Error('Expected all five nodes and both feedback paths to survive');
    for (const element of external) expect(result.elements.find((current) => current.id === element.id)).toMatchObject(element);
    const nodes = result.elements.filter((element): element is PPTShapeElement => element.type === 'shape' && element.id.includes('-node-'));
    const lines = result.elements.filter((element): element is PPTLineElement => element.type === 'line');
    const labels = result.elements.filter((element): element is PPTTextElement => element.type === 'text' && element.id.includes('-edge-label-'));
    expect(nodes.map((node) => node.text!.content.replace(/<[^>]+>/gu, ''))).toEqual(plan.nodes.map((node) => node.label));
    expect(lines).toHaveLength(plan.edges.length);
    expect(labels.map((label) => label.content.replace(/<[^>]+>/gu, ''))).toEqual(plan.edges.flatMap((edge) => edge.label ? [edge.label] : []));
    const connectorClearance = (point: number[], node: PPTShapeElement): boolean => {
      const dx = Math.max(node.left - point[0]!, 0, point[0]! - node.left - node.width);
      const dy = Math.max(node.top - point[1]!, 0, point[1]! - node.top - node.height);
      return Math.max(dx, dy) >= 6 - 0.01 && Math.max(dx, dy) <= 10.5 + 0.01;
    };
    for (const [index, edge] of plan.edges.entries()) {
      const line = lines.find((item) => item.id === `first-pass-component-0-edge-${index}`)!;
      expect(line).toBeDefined();
      expect(line.points).toEqual(['', 'arrow']);
      expect(connectorClearance([line.left + line.start[0], line.top + line.start[1]], nodes.find((node) => node.id.endsWith(`-node-${edge.from}`))!)).toBe(true);
      expect(connectorClearance([line.left + line.end[0], line.top + line.end[1]], nodes.find((node) => node.id.endsWith(`-node-${edge.to}`))!)).toBe(true);
    }
    if (includeDetails) {
      // The saved native explanation did not use the new reservation. Retain
      // every paid element and expose the concrete conflict rather than hide
      // a feedback edge or claim the old page has passed the new layout.
      expect(result.qualityDiagnostics).toEqual(expect.arrayContaining([
        expect.stringContaining('layout conflict'), expect.stringContaining('detail_list overlaps'),
      ]));
    } else expect(result.qualityDiagnostics ?? []).toEqual([]);
    expect(result.relationshipPresentation!.regions[0]!.frames).toHaveLength(1);
    expect(lines.filter((line) => line.style === 'dashed')).toHaveLength(2);
    for (const node of plan.nodes) expect(result.contentBindings).toContainEqual({
      sourceContentId: `diagram-node:${node.id}`, elementId: `first-pass-component-0-node-${node.id}` });
    expect(outline).toEqual(before);
  });

  it.each([
    { plan: branch, presentation: 'cards', left: 60, top: 106, width: 420, height: 288 },
    { plan: sequence, presentation: 'steps', left: 60, top: 128, width: 240, height: 327 },
  ] as const)('keeps all live $presentation content in a verified free region when visible shafts need more space', async ({ plan, presentation, ...rect }) => {
    const outline = { ...page, visualIntent: { representation: 'native-diagram' as const, observationGoal: '完整顺序、分叉与汇合', diagram: plan } };
    const ai = vi.fn(async () => JSON.stringify({ elements: [
      { id: 'heading', type: 'text', left: 60, top: 50, width: 880, height: 46, content: '<p style="font-size:30px">完整关系</p>' },
      { id: 'explanation', type: 'text', left: 520, top: 128, width: 420, height: 150, content: '<p style="font-size:18px">保留首次创作的独立解释区域。</p>' },
    ], components: [{ kind: 'diagram', id: 'authored-graph', orientation: 'vertical', presentation, ...rect }] }));
    const failure = vi.fn();
    const result = await generateSceneContent(outline, ai, { componentAuthoring: true, preserveNativeComposition: true, textMeasure: measure, onFailure: failure });
    expect(ai).toHaveBeenCalledOnce();
    expect(failure).not.toHaveBeenCalled();
    if (!result || !('elements' in result)) throw new Error('Expected original native composition');
    expect(result.elements).toContainEqual(expect.objectContaining({ id: 'explanation', left: 520, top: 128, width: 420 }));
    expect(result.qualityDiagnostics ?? []).not.toContainEqual(expect.stringMatching(/not fit|retaining the complete graph|allocations overlap|collision/u));
    expect(result.elements.filter((el) => el.id.startsWith('first-pass-component-0-node-'))).toHaveLength(plan.nodes.length);
    expect(result.elements.filter((el) => el.id.startsWith('first-pass-component-0-edge-') && el.type === 'line')).toHaveLength(plan.edges.length);
    if (presentation === 'steps') for (const node of plan.nodes) {
      expect(result.contentBindings).toContainEqual({ sourceContentId: `diagram-node:${node.id}`, elementId: `first-pass-component-0-node-${node.id}` });
      expect(result.contentBindings).toContainEqual({ sourceContentId: `diagram-node:${node.id}`, elementId: `first-pass-component-0-number-${node.id}` });
    }
    for (const el of result.elements.filter((el) => el.id.startsWith('first-pass-component-0-') && el.type !== 'line')) {
      expect(el.left).toBeGreaterThanOrEqual(50);
      expect(el.top).toBeGreaterThanOrEqual(104);
      expect(el.left + el.width).toBeLessThanOrEqual(512);
      expect(el.top + ('height' in el ? el.height : 0)).toBeLessThanOrEqual(512.5);
    }
  });

  it('supplies reproducible measurements for the chosen orientation, presentation, font and full caption before the only model call', async () => {
    const plan = { ...sequence, annotation: '依照真实顺序执行，各阶段都有独立职责。' };
    const outline = { ...page, visualIntent: { representation: 'native-diagram' as const, observationGoal: '完整七阶段', diagram: plan } };
    const ai = vi.fn(async (_system: string, prompt: string) => {
      const entries = JSON.parse(prompt.match(/Measured complete diagram space references, scoped by rendering profile: (\[[^\n]*\])/u)![1]) as Array<{
        width: number; height: number; orientation: 'vertical' | 'horizontal'; presentation: 'cards' | 'steps'; nodeFontSize: number; annotationIncluded: boolean; minimumTop: number;
      }>;
      expect(entries.length).toBeGreaterThan(0);
      expect(entries.some((entry) => entry.annotationIncluded)).toBe(true);
      expect(entries.some((entry) => entry.presentation === 'steps' && entry.orientation === 'vertical' && !entry.annotationIncluded)).toBe(true);
      for (const { nodeFontSize, annotationIncluded, minimumTop, ...entry } of entries) {
        expect(nodeFontSize).toBe(18);
        await expect(compileMeasuredDiagramComponent({ ...plan, annotation: annotationIncluded ? plan.annotation : undefined,
          type: 'diagram', id: 'measured', left: 50, top: minimumTop, ...entry }, measure,
        { nodeFontSize, preserveNativeComposition: true })).resolves.toBeInstanceOf(Array);
      }
      const selected = entries.find((entry) => entry.orientation === 'vertical' && entry.presentation === 'steps' && !entry.annotationIncluded)!;
      const { minimumTop, ...profile } = selected;
      return JSON.stringify({ elements: [], components: [{ kind: 'diagram', id: 'seven-stages', left: 50, top: minimumTop, ...profile }] });
    });
    const result = await generateSceneContent(outline, ai, { componentAuthoring: true, preserveNativeComposition: true, textMeasure: measure,
      responseAuthoringContent: (response) => ({ response, content: [] }) });
    expect(ai).toHaveBeenCalledOnce();
    if (!result || !('elements' in result)) throw new Error('Expected native single-response slide');
    expect(result.qualityDiagnostics ?? []).toEqual([]);
  });
});


describe('source graph failures stop before page authoring', () => {
  it('reports the source outline identity and does not call the provider or layout measurement', async () => {
    const outline: SceneOutline = { ...page, id: 'invalid-source-graph', visualIntent: {
      representation: 'native-diagram', observationGoal: '保留真实来源关系',
      diagram: { topology: 'graph', nodes: [{ id: 'a', label: '输入' }, { id: 'b', label: '输出' }],
        edges: [{ from: 'a', to: 'typo' }] } } };
    const ai = vi.fn<AICallFn>(), measurement = vi.fn(measure);
    await expect(generateSceneContent(outline, ai, { componentAuthoring: true, textMeasure: measurement }))
      .rejects.toMatchObject({ name: 'DiagramValidationError', code: 'diagram-edge-endpoint',
        stage: 'diagram', artifactId: outline.id });
    expect(ai).not.toHaveBeenCalled();
    expect(measurement).not.toHaveBeenCalled();
  });

  it('adds the current graph capability only for new graph plans in the archived native profile', () => {
    const legacy = restoredComponentAuthoringContract({ visualIntent: { representation: 'native-diagram', observationGoal: '', diagram: branch } });
    const current = restoredComponentAuthoringContract({ visualIntent: { representation: 'native-diagram', observationGoal: '',
      diagram: { ...branch, topology: 'graph' } } });
    expect(legacy.system).not.toContain('Use topology=graph');
    expect(current.system).toContain('Use topology=graph');
    expect(current.system).toContain('Endpoints reference node IDs');
  });
});
