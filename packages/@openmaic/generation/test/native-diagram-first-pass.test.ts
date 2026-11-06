import { describe, expect, it, vi } from 'vitest';
import type { PPTLineElement, PPTShapeElement, PPTTextElement } from '@openmaic/dsl';
import { generateSceneContent } from '../src/scene-generator.js';
import { compileMeasuredDiagramComponent, DiagramAllocationError } from '../src/diagram-compiler.js';
import type { SceneOutline } from '../src/outline-types.js';
import type { TextMeasure } from '../src/text-layout-compiler.js';
import type { AICallFn } from '../src/index.js';
import { previousUnmeasuredDiagramPrompt, previousMeasuredDiagramPrefixPrompts, restoredComponentAuthoringContract, isPreviousMeasuredDiagramPrompt } from '../src/restored-component-authoring-contract.js';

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
  it('continues with all original graph content and a true review marker when every measured layout candidate is too small', async () => {
    const failure = vi.fn();
    const oversized = { topology: 'graph' as const,
      nodes: [{ id: 'huge-start', label: '原始观察资料和必要条件'.repeat(28) },
        { id: 'huge-end', label: '完整分析过程和真实结果'.repeat(28) }],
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
    expect(previousPrompt).not.toBeNull();
    expect(previousPrompt).toContain(restoredComponentAuthoringContract(outline).user);
    expect(currentPrompt).not.toContain('before an optional selected annotation: []');
    // The source, instructions and all surrounding page material remain byte-identical.
    expect(previousPrompt).toBe(currentPrompt.replace(
      /(?<=before an optional selected annotation: )\[[^\n]*?\](?=\. Choose one complete width\/height pair)/u, '[]'));
    expect(previousUnmeasuredDiagramPrompt(outline, previousPrompt!)).toBeNull();
    expect(previousUnmeasuredDiagramPrompt(outline, currentPrompt + currentPrompt)).toBeNull();
    expect(previousUnmeasuredDiagramPrompt({ ...outline, visualIntent: { ...outline.visualIntent,
      diagram: { ...plan, topology: 'branch' } } }, currentPrompt)).toBeNull();
    expect(previousUnmeasuredDiagramPrompt({ ...outline, visualIntent: { ...outline.visualIntent,
      diagram: { ...plan, edges: [...plan.edges, { from: 'dry', to: 'vapor', label: 'real sequence' }] } } }, currentPrompt)).toBeNull();
  });

  it('keeps complete canonical branches while leaving a source explanation caption to restored page authoring', async () => {
    const plan = { ...branch, annotation: '完整解释的原文证据，不必重复成为图内大段文字。' };
    const outline = { ...page, visualIntent: { representation: 'native-diagram' as const,
      observationGoal: '完整分支及条件', diagram: plan } };
    const ai = vi.fn<AICallFn>(async () => JSON.stringify({ elements: [{ id: 'explanation', type: 'text',
      left: 520, top: 128, width: 420, height: 150, content: '<p>同化融入现有结构，冲突时通过顺应调整结构。</p>' }],
    components: [{ type: 'diagram', id: 'relationship', left: 60, top: 120, width: 420, height: 350,
      annotation: '相容与冲突带来不同路径' }] }));
    const result = await generateSceneContent(outline, ai, { componentAuthoring: true,
      preserveNativeComposition: true, nativeDesignBaseline: '4615a98d', textMeasure: measure });
    if (!result || !('elements' in result)) throw new Error('Expected usable restored native page');
    expect(ai).toHaveBeenCalledOnce();
    expect(result.elements.filter((element) => element.id.includes('-node-'))).toHaveLength(branch.nodes.length);
    expect(result.elements.filter((element) => element.type === 'line')).toHaveLength(branch.edges.length);
    const caption = result.elements.find((element) => element.id.endsWith('-annotation'));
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
      && node.top >= 180 && node.top + node.height <= 512)).toBe(true);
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
      ...(includeDetails ? [{ id: 'detail_list', type: 'text', left: 496, top: 238, width: 428, height: 142,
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
    const onBoundary = (point: number[], node: PPTShapeElement): boolean => {
      const [x, y] = point as [number, number], tolerance = 0.001;
      return x >= node.left - tolerance && x <= node.left + node.width + tolerance
        && y >= node.top - tolerance && y <= node.top + node.height + tolerance
        && [Math.abs(x - node.left), Math.abs(x - node.left - node.width),
          Math.abs(y - node.top), Math.abs(y - node.top - node.height)].some((distance) => distance <= tolerance);
    };
    for (const [index, edge] of plan.edges.entries()) {
      const line = lines.find((item) => item.id === `first-pass-component-0-edge-${index}`)!;
      expect(line).toBeDefined();
      expect(line.points).toEqual(['', 'arrow']);
      expect(onBoundary([line.left + line.start[0], line.top + line.start[1]], nodes.find((node) => node.id.endsWith(`-node-${edge.from}`))!)).toBe(true);
      expect(onBoundary([line.left + line.end[0], line.top + line.end[1]], nodes.find((node) => node.id.endsWith(`-node-${edge.to}`))!)).toBe(true);
    }
    expect(result.qualityDiagnostics ?? []).toEqual([]);
    expect(lines.filter((line) => line.style === 'dashed')).toHaveLength(2);
    if (includeDetails) expect(labels.some((label) => label.content.includes('<br>'))).toBe(true);
    for (const node of plan.nodes) expect(result.contentBindings).toContainEqual({
      sourceContentId: `diagram-node:${node.id}`, elementId: `first-pass-component-0-node-${node.id}` });
    expect(outline).toEqual(before);
  });

  it.each([
    { plan: branch, presentation: 'cards', left: 60, top: 106, width: 420, height: 288 },
    { plan: sequence, presentation: 'steps', left: 60, top: 128, width: 240, height: 327 },
  ] as const)('compiles the live $presentation allocation without changing the page or growing outside its region', async ({ plan, presentation, ...rect }) => {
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
      expect(el.left).toBeGreaterThanOrEqual(rect.left);
      expect(el.top).toBeGreaterThanOrEqual(rect.top);
      expect(el.left + el.width).toBeLessThanOrEqual(rect.left + rect.width + 0.5);
      expect(el.top + ('height' in el ? el.height : 0)).toBeLessThanOrEqual(rect.top + rect.height + 0.5);
    }
  });

  it('supplies reproducible measurements for the chosen orientation, presentation, font and full caption before the only model call', async () => {
    const plan = { ...sequence, annotation: '依照真实顺序执行，各阶段都有独立职责。' };
    const outline = { ...page, visualIntent: { representation: 'native-diagram' as const, observationGoal: '完整七阶段', diagram: plan } };
    const ai = vi.fn(async (_system: string, prompt: string) => {
      const entries = JSON.parse(prompt.match(/Measured complete diagram space references, scoped by rendering profile: (\[[^\n]*\])/u)![1]) as Array<{
        width: number; height: number; orientation: 'vertical' | 'horizontal'; presentation: 'cards' | 'steps'; nodeFontSize: number; annotationIncluded: boolean;
      }>;
      expect(entries.length).toBeGreaterThan(0);
      expect(entries.some((entry) => entry.presentation === 'steps' && entry.orientation === 'vertical' && entry.annotationIncluded)).toBe(true);
      expect(entries.some((entry) => entry.presentation === 'steps' && entry.orientation === 'vertical' && !entry.annotationIncluded)).toBe(true);
      for (const { nodeFontSize, annotationIncluded, ...entry } of entries) {
        expect(nodeFontSize).toBe(18);
        await expect(compileMeasuredDiagramComponent({ ...plan, annotation: annotationIncluded ? plan.annotation : undefined,
          type: 'diagram', id: 'measured', left: 50, top: 140, ...entry }, measure,
        { nodeFontSize, preserveNativeComposition: true })).resolves.toBeInstanceOf(Array);
      }
      const selected = entries.find((entry) => entry.orientation === 'vertical' && entry.presentation === 'steps' && entry.annotationIncluded)!;
      return JSON.stringify({ elements: [], components: [{ kind: 'diagram', id: 'seven-stages', left: 50, top: 140, ...selected }] });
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
