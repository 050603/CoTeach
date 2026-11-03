import { describe, expect, it, vi } from 'vitest';
import { compileManuscriptVisualActions, generateManuscriptVisualActions,
  DEMONSTRATION_MANUSCRIPT_VISUAL_ACTION_VERSION, REASONING_MANUSCRIPT_VISUAL_ACTION_VERSION } from './manuscript-visual-actions';
import { normalizeTeachingToolPlan, findWhiteboardPlanIssues } from './teaching-tool-plan';
import type { NarrationModuleOutput } from './action-binding-types';
import type { SceneOutline } from '../types/generation';

const outline: SceneOutline = { id: 'demonstration-page', type: 'slide', title: '分类与支架撤去',
  description: '从提示到独立检验', keyPoints: [], order: 0 };
const text = '先看叶片样本。用步骤卡观察特征。把叶片归入同类。撤去步骤卡。留下检验清单。分类完成后回到幻灯片。';
const source = '按照叶片特征分类，能够独立完成后撤去步骤提示，保留检验清单。';
const narration: NarrationModuleOutput = { pageId: outline.id,
  segments: [{ id: 'saved-speech', pageId: outline.id, text, semanticIds: ['classification'] }] };
const at = (quote: string) => ({ speechId: 'saved-speech', speechAnchor: { quote, occurrence: 0 } });
const board = () => ({ title: '分类与独立检查', teaching: { question: '怎样撤去提示并保留检验依据？',
  reason: '需要看清同一对象归类和临时支架撤去的变化', representation: 'worked-example', sourceBasis: [source] },
  demonstration: {
    zones: [{ key: 'examples', label: '待分类' }, { key: 'classified', label: '同类结果' }],
    objects: [
      { key: 'leaf', label: '叶片样本', visual: 'leaf', zone: 'examples', role: 'evidence' },
      { key: 'card', label: '步骤卡', detail: '观察特征再分类', visual: 'card', zone: 'examples', role: 'support' },
      { key: 'check', label: '检验清单', detail: '核对共同特征', visual: 'checklist', zone: 'classified', role: 'result' },
    ],
  },
  steps: [
    { operations: [{ type: 'reveal', keys: ['leaf'], basis: '先建立分类所需的真实样本' }], ...at('先看叶片样本') },
    { operations: [{ type: 'reveal', keys: ['card'], basis: '暂时提供观察特征的步骤提示' }], ...at('用步骤卡') },
    { operations: [{ type: 'move', keys: ['leaf'], toZone: 'classified', basis: '观察到的特征满足该类别条件' }], ...at('把叶片归入同类') },
    { operations: [{ type: 'withdraw', keys: ['card'], basis: '已经能够独立分类，因此撤去临时步骤提示' }], ...at('撤去步骤卡') },
    { operations: [{ type: 'reveal', keys: ['check'], basis: '撤去提示后仍需保留结果检验依据' }], ...at('留下检验清单') },
  ], exit: at('分类完成后') });
const response = (value: unknown = board()) => ({ pageId: outline.id, cues: [], whiteboards: [value] });
const compile = (output = response()) => compileManuscriptVisualActions({ outline, content: { elements: [] },
  narration, reasoningPolicy: true, output });

describe('teaching demonstration generation and saved contract', () => {
  it('compiles object changes into anchored scene snapshots and preserves speech and semantic identity', () => {
    const result = compile();
    expect(result.issues).toEqual([]);
    expect(result.actions.filter((action) => action.type === 'speech')).toEqual([{ id: 'saved-speech', type: 'speech', text }]);
    const images = result.actions.filter((action) => action.type === 'wb_draw_image');
    expect(images).toHaveLength(board().steps.length);
    expect(new Set(images.map((image) => image.elementId)).size).toBe(1);
    expect(new Set(images.map((image) => image.src)).size).toBe(images.length);
    expect(images.map((image) => image.speechAnchor)).toEqual(board().steps.map((step) => step.speechAnchor));
    const [plan] = normalizeTeachingToolPlan(result.teachingToolPlan);
    expect(plan.whiteboard?.demonstration).toEqual(board().demonstration);
    expect(plan.whiteboard?.steps).toEqual(board().steps);
    expect(findWhiteboardPlanIssues(plan, result.actions)).toEqual([]);
  });

  it('detects an early extra snapshot and a changed snapshot despite the expected states remaining present', () => {
    const result = compile();
    const [plan] = normalizeTeachingToolPlan(result.teachingToolPlan);
    const images = result.actions.filter((action) => action.type === 'wb_draw_image');
    const leaked = [...result.actions, { ...images.at(-1)!, id: `${images[0].id}:early`, ...at('先看叶片样本') }];
    expect(findWhiteboardPlanIssues(plan, leaked).some((issue) => issue.includes('未按指定讲词'))).toBe(true);
    const changed = result.actions.map((action) => action.id === images[1].id && action.type === 'wb_draw_image'
      ? { ...action, src: images[0].src } : action);
    expect(findWhiteboardPlanIssues(plan, changed).some((issue) => issue.includes('对应演示状态'))).toBe(true);
    const shrunken = result.actions.map((action) => action.id === images[1].id && action.type === 'wb_draw_image'
      ? { ...action, width: action.width / 2, height: action.height / 2 } : action);
    expect(findWhiteboardPlanIssues(plan, shrunken).some((issue) => issue.includes('对应演示状态'))).toBe(true);
  });

  it('keeps required original facts when an otherwise complete demonstration does not contain them', () => {
    const result = compile();
    const [plan] = normalizeTeachingToolPlan(result.teachingToolPlan);
    plan.content.push('不可遗漏的观察条件');
    expect(findWhiteboardPlanIssues(plan, result.actions)).toContain('白板“分类与独立检查”未展示原计划要点“不可遗漏的观察条件”');
  });

  it('rejects mixed representations and malformed operations without rewriting the saved speech', () => {
    const mixed = { ...board(), reasoning: { objects: [{ key: 'extra', kind: 'text', role: 'condition', content: '不允许混用' }] } };
    const result = compile(response(mixed));
    expect(result.issues.length).toBeGreaterThan(0);
    expect(result.actions).toEqual([{ id: 'saved-speech', type: 'speech', text }]);
    const malformed = board();
    malformed.steps[2].operations[0].type = 'arbitrary-javascript';
    const invalid = compile(response(malformed));
    expect(invalid.issues.some((issue) => issue.message.includes('无法核验'))).toBe(true);
    const [saved] = normalizeTeachingToolPlan([{ id: 'bad', tool: 'whiteboard', purpose: '分类', trigger: '分类时',
      content: ['叶片样本'], whiteboard: malformed }]);
    expect(saved.whiteboard).toBeUndefined();
    expect(saved.whiteboardValidationIssues?.length).toBeGreaterThan(0);
  });

  it('repairs a missing anchor locally once while retaining the actual changes and their explanations', async () => {
    const broken = board();
    broken.steps[2].speechAnchor.quote = '不存在的分类锚点';
    const repaired = board();
    repaired.steps[2].operations[0].basis = '未经要求的重新措辞';
    const aiCall = vi.fn().mockResolvedValueOnce(JSON.stringify(response(broken)))
      .mockResolvedValueOnce(JSON.stringify({ pageId: outline.id, repairs: [{ index: 0, board: repaired }] }));
    const result = await generateManuscriptVisualActions({ outline, content: { elements: [] }, narration,
      reasoningPolicy: true, demonstrationPolicy: true, teachingSourceContext: source, aiCall });
    expect(aiCall).toHaveBeenCalledTimes(2);
    expect(result.issues).toEqual([]);
    expect(result.teachingToolPlan?.[0].whiteboard?.steps[2].operations?.[0].basis).toBe(board().steps[2].operations[0].basis);
    expect(result.actions.filter((action) => action.type === 'speech')).toEqual([{ id: 'saved-speech', type: 'speech', text }]);
  });

  it.each(['object', 'role', 'movement', 'relation'] as const)('refuses a repair that deletes or alters a required %s', async (mutation) => {
    const broken = board();
    broken.steps[2].speechAnchor.quote = 'missing';
    const repaired = board();
    const withRelation = (value: ReturnType<typeof board>) => ({ ...value, demonstration: { ...value.demonstration,
      relations: [{ key: 'supports', from: 'card', to: 'leaf', label: '提供步骤提示' }] } });
    let original: unknown = broken;
    let candidate: unknown = repaired;
    if (mutation === 'object') repaired.demonstration.objects[0].detail = '替代原始内容';
    if (mutation === 'role') repaired.demonstration.objects[0].role = 'support';
    if (mutation === 'movement') repaired.steps[2].operations = [{ type: 'focus', keys: ['leaf'], basis: '仅仅强调' }];
    if (mutation === 'relation') {
      original = withRelation(broken);
      candidate = withRelation(repaired);
      (candidate as ReturnType<typeof withRelation>).demonstration.relations[0].to = 'check';
    }
    // Altering an existing detail is a fact change; add it to both first when
    // testing that a repair cannot replace a given with another description.
    if (mutation === 'object') broken.demonstration.objects[0].detail = '保留边缘与叶脉特征';
    const baseline = compile(response(original));
    const aiCall = vi.fn().mockResolvedValueOnce(JSON.stringify(response(original)))
      .mockResolvedValueOnce(JSON.stringify({ pageId: outline.id, repairs: [{ index: 0, board: candidate }] }));
    const result = await generateManuscriptVisualActions({ outline, content: { elements: [] }, narration,
      reasoningPolicy: true, demonstrationPolicy: true, teachingSourceContext: source, aiCall });
    expect(aiCall).toHaveBeenCalledTimes(2);
    expect(result.actions).toEqual(baseline.actions);
    expect(result.issues.length).toBeGreaterThan(0);
  });

  it('pins the demonstration prompt separately and leaves an ordinary page on the PPT', async () => {
    const aiCall = vi.fn().mockResolvedValue(JSON.stringify({ pageId: outline.id, cues: [], whiteboards: [] }));
    const input = { outline, content: { elements: [] }, narration, reasoningPolicy: true, teachingSourceContext: source, aiCall };
    await generateManuscriptVisualActions(input);
    expect(aiCall.mock.calls[0][0]).not.toContain('TEACHING_DEMONSTRATION_V1');
    aiCall.mockClear();
    const result = await generateManuscriptVisualActions({ ...input, demonstrationPolicy: true });
    expect(aiCall).toHaveBeenCalledTimes(1);
    expect(aiCall.mock.calls[0][0]).toContain('TEACHING_DEMONSTRATION_V1');
    expect(aiCall.mock.calls[0][0]).toContain('withdraw removes only support');
    expect(REASONING_MANUSCRIPT_VISUAL_ACTION_VERSION).toBe('manuscript-visual-actions-v4-reasoning-board-v1');
    expect(DEMONSTRATION_MANUSCRIPT_VISUAL_ACTION_VERSION).toBe('manuscript-visual-actions-v5-demonstration-board-v1');
    expect(result.actions).toEqual([{ id: 'saved-speech', type: 'speech', text }]);
    expect(result.issues).toEqual([]);
  });
});
