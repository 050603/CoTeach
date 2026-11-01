import { describe, expect, it, vi } from 'vitest';
import { compileManuscriptVisualActions, generateManuscriptVisualActions } from './manuscript-visual-actions';
import { normalizeTeachingToolPlan, findWhiteboardPlanIssues } from './teaching-tool-plan';
import type { NarrationModuleOutput } from './action-binding-types';
import type { SceneOutline } from '../types/generation';

const outline: SceneOutline = { id: 'reasoning-page', type: 'slide', title: '判断依据', description: '解释必要条件', keyPoints: [], order: 0 };
const text = '先看已知条件。依据规则进行推理。于是得到结论。解释结束回到幻灯片。';
const narration: NarrationModuleOutput = { pageId: outline.id,
  segments: [{ id: 'speech', pageId: outline.id, text, semanticIds: ['reasoning'] }] };
const source = '条件成立时，按照规则可以得到结论。';
const at = (quote: string) => ({ speechId: 'speech', speechAnchor: { quote, occurrence: 0 } });
const board = () => ({ title: '条件到结论', teaching: { question: '为什么能得出结论？', reason: '让学生看清规则作用的条件',
  representation: 'worked-example', sourceBasis: [source] }, reasoning: { objects: [
  { key: 'condition', kind: 'text', role: 'condition', content: '已知条件成立' },
  { key: 'change', kind: 'text', role: 'step', content: '按规则推理', basis: '条件满足规则的适用范围', dependsOn: ['condition'] },
  { key: 'answer', kind: 'text', role: 'conclusion', content: '得到结论', dependsOn: ['change'] },
] }, steps: [{ reveal: ['condition'], ...at('先看已知条件') }, { reveal: ['change'], ...at('依据规则') },
  { reveal: ['answer'], ...at('于是得到结论') }], exit: at('解释结束') });
const response = (value: unknown = board()) => ({ pageId: outline.id, cues: [], whiteboards: [value] });
const compile = (output = response()) => compileManuscriptVisualActions({ outline, content: { elements: [] },
  narration, reasoningPolicy: true, output });

describe('source-grounded reasoning whiteboard orchestration', () => {
  it('persists the same contract through normalization and audits exact first reveals', () => {
    const result = compile();
    expect(result.issues).toEqual([]);
    expect(result.actions.filter((action) => action.type === 'speech')).toEqual([{ id: 'speech', type: 'speech', text }]);
    const plans = normalizeTeachingToolPlan(result.teachingToolPlan);
    expect(plans[0].whiteboard?.teaching).toEqual(board().teaching);
    expect(plans[0].whiteboard?.reasoning).toEqual(board().reasoning);
    expect(findWhiteboardPlanIssues(plans[0], result.actions)).toEqual([]);
    const leaked = result.actions.map((action) => action.type === 'wb_draw_text' && action.elementId?.endsWith(':answer')
      ? { ...action, speechAnchor: { quote: '先看已知条件' } } : action);
    expect(findWhiteboardPlanIssues(plans[0], leaked).some((issue) => issue.includes('首次显示'))).toBe(true);
  });

  it('repairs one diagnosed group once without changing speech or other groups', async () => {
    const broken = board();
    broken.steps[1].speechAnchor.quote = '不在已保存讲稿中';
    const aiCall = vi.fn().mockResolvedValueOnce(JSON.stringify(response(broken)))
      .mockResolvedValueOnce(JSON.stringify({ pageId: outline.id, repairs: [{ index: 0, board: board() }] }));
    const result = await generateManuscriptVisualActions({ outline, content: { elements: [] }, narration,
      reasoningPolicy: true, teachingSourceContext: source, aiCall });
    expect(aiCall).toHaveBeenCalledTimes(2);
    expect(aiCall.mock.calls[1][0]).toContain('LOCAL_WHITEBOARD_REPAIR');
    expect(result.issues).toEqual([]);
    expect(result.actions.filter((action) => action.type === 'speech')).toEqual([{ id: 'speech', type: 'speech', text }]);
    expect(narration.segments[0].text).toBe(text);
  });

  it('keeps the first draft when a repair deletes conditions or introduces new defects', async () => {
    const broken = board();
    broken.steps[1].speechAnchor.quote = 'missing';
    const truncated = board();
    truncated.reasoning.objects[0].content = '缩短';
    const aiCall = vi.fn().mockResolvedValueOnce(JSON.stringify(response(broken)))
      .mockResolvedValueOnce(JSON.stringify({ pageId: outline.id, repairs: [{ index: 0, board: truncated }] }));
    const baseline = compile(response(broken));
    const result = await generateManuscriptVisualActions({ outline, content: { elements: [] }, narration,
      reasoningPolicy: true, teachingSourceContext: source, aiCall });
    expect(result.actions).toEqual(baseline.actions);
    expect(result.issues.length).toBeGreaterThan(0);
    expect(aiCall).toHaveBeenCalledTimes(2);
  });

  it('records unverified source and intent instead of accepting an unsupported success', async () => {
    const unsupported = board();
    unsupported.teaching.sourceBasis = ['教材中并不存在的结论'];
    const aiCall = vi.fn().mockResolvedValue(JSON.stringify(response(unsupported)));
    const result = await generateManuscriptVisualActions({ outline, content: { elements: [] }, narration,
      reasoningPolicy: true, teachingSourceContext: source, aiCall });
    expect(result.issues.some((issue) => issue.message.includes('教材依据未出现在'))).toBe(true);
    expect(result.actions.some((action) => action.type === 'speech')).toBe(true);
    expect(aiCall).toHaveBeenCalledTimes(2);
  });

  it('leaves ordinary pages on the PPT and performs no repair for legacy calls', async () => {
    const aiCall = vi.fn().mockResolvedValue(JSON.stringify({ pageId: outline.id, cues: [], whiteboards: [] }));
    const result = await generateManuscriptVisualActions({ outline, content: { elements: [] }, narration,
      reasoningPolicy: true, teachingSourceContext: source, aiCall });
    expect(result.issues).toEqual([]);
    expect(result.actions).toEqual([{ id: 'speech', type: 'speech', text }]);
    const broken = board();
    broken.steps[1].speechAnchor.quote = 'missing';
    aiCall.mockClear().mockResolvedValue(JSON.stringify(response(broken)));
    await generateManuscriptVisualActions({ outline, content: { elements: [] }, narration, aiCall });
    expect(aiCall).toHaveBeenCalledTimes(1);
  });

  it('does not assign successive operations to the same spoken trigger', () => {
    const sameTime = board();
    sameTime.steps[1].speechAnchor = { ...sameTime.steps[0].speechAnchor };
    expect(compile(response(sameTime)).issues.some((issue) => issue.message.includes('先后顺序无法核验'))).toBe(true);
  });

  it('rejects returning to the PPT inside the final spoken step', () => {
    const tooEarly = board();
    tooEarly.exit = at('得到结论');
    const result = compile(response(tooEarly));
    expect(result.issues.some((issue) => issue.message.includes('最后一步讲解重叠'))).toBe(true);
    expect(result.actions.filter((action) => action.type === 'speech')).toEqual([{ id: 'speech', type: 'speech', text }]);
  });

  it('keeps the better first draft when a repair moves the defect to a new step', async () => {
    const broken = board();
    broken.steps[1].speechAnchor.quote = 'missing';
    const movedDefect = board();
    movedDefect.exit.speechAnchor.quote = 'another missing phrase';
    const aiCall = vi.fn().mockResolvedValueOnce(JSON.stringify(response(broken)))
      .mockResolvedValueOnce(JSON.stringify({ pageId: outline.id, repairs: [{ index: 0, board: movedDefect }] }));
    const result = await generateManuscriptVisualActions({ outline, content: { elements: [] }, narration,
      reasoningPolicy: true, teachingSourceContext: source, aiCall });
    expect(result.actions).toEqual(compile(response(broken)).actions);
    expect(aiCall).toHaveBeenCalledTimes(2);
  });

  it('retains the original explanation when a layout repair paraphrases an unchanged fact', async () => {
    const broken = board();
    broken.steps[1].speechAnchor.quote = 'missing';
    const repaired = board();
    repaired.reasoning.objects[1].basis = '另一个无须采用的表述';
    const aiCall = vi.fn().mockResolvedValueOnce(JSON.stringify(response(broken)))
      .mockResolvedValueOnce(JSON.stringify({ pageId: outline.id, repairs: [{ index: 0, board: repaired }] }));
    const result = await generateManuscriptVisualActions({ outline, content: { elements: [] }, narration,
      reasoningPolicy: true, teachingSourceContext: source, aiCall });
    expect(result.issues).toEqual([]);
    expect(result.teachingToolPlan?.[0].whiteboard?.reasoning?.objects[1].basis).toBe(board().reasoning.objects[1].basis);
  });

  it('does not render a model-invented image source', async () => {
    const invented = board();
    const withImage = { ...invented, reasoning: { objects: [{ key: 'image', kind: 'image', role: 'condition',
      src: 'https://invented.invalid/source.png', aspectRatio: 2 }, ...invented.reasoning.objects] } };
    const aiCall = vi.fn().mockResolvedValue(JSON.stringify(response(withImage)));
    const result = await generateManuscriptVisualActions({ outline, content: { elements: [] }, narration,
      reasoningPolicy: true, teachingSourceContext: source, aiCall });
    expect(result.issues.some((issue) => issue.message.includes('不存在的图片'))).toBe(true);
    expect(result.actions.some((action) => action.type === 'wb_draw_image')).toBe(false);
  });

  it('binds an omitted PPT speech owner only when its exact anchor is unambiguous', () => {
    const cue = { type: 'spotlight', target: { elementId: 'label' }, speechAnchor: { quote: '依据规则' } };
    const content = { elements: [{ id: 'label', type: 'text' as const, content: '规则', left: 0, top: 0,
      width: 500, height: 100, rotate: 0, defaultFontName: 'Noto Sans SC', defaultColor: '#000000' }] };
    const result = compileManuscriptVisualActions({ outline, content, narration, reasoningPolicy: true,
      output: { pageId: outline.id, cues: [cue] } });
    expect(result.issues).toEqual([]);
    expect(result.actions.some((action) => action.type === 'spotlight' && action.speechId === 'speech')).toBe(true);
    const ambiguous = { ...narration, segments: [...narration.segments, { ...narration.segments[0], id: 'another' }] };
    const invalid = compileManuscriptVisualActions({ outline, content, narration: ambiguous, reasoningPolicy: true,
      output: { pageId: outline.id, cues: [cue] } });
    expect(invalid.issues.some((issue) => issue.message.includes('讲稿编号'))).toBe(true);
    expect(invalid.actions.some((action) => action.type === 'spotlight')).toBe(false);
  });

  it('compiles real flow routes without mistaking split segments for missing endpoints', () => {
    const result = compile(response({ title: '规则与结论', teaching: { ...board().teaching, representation: 'causal-process' },
      diagram: { panels: [{ key: 'flow', kind: 'branches', nodes: [
        { key: 'condition', label: '条件成立', role: 'source' }, { key: 'change', label: '应用规则' },
        { key: 'answer', label: '得到结论', role: 'result' },
      ], relations: [{ key: 'first-edge', from: 'condition', to: 'change', kind: 'sequence' },
        { key: 'second-edge', from: 'change', to: 'answer', kind: 'sequence' }] }] },
      steps: [{ reveal: ['condition'], ...at('先看已知条件') },
        { reveal: ['change', 'first-edge'], ...at('依据规则') },
        { reveal: ['answer', 'second-edge'], ...at('于是得到结论') }], exit: at('解释结束') }));
    expect(result.issues).toEqual([]);
    expect(result.teachingToolPlan?.[0].whiteboard?.diagram?.panels[0].kind).toBe('flow');
    expect(result.actions.filter((action) => action.type === 'wb_draw_text').every((action) => action.fontName === 'Noto Sans SC')).toBe(true);
  });
});
