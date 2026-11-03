import { describe, expect, it } from 'vitest';
import { compileWhiteboardDemonstration, parseDemonstrationOperations, parseWhiteboardDemonstration,
  type DemonstrationStep, type WhiteboardDemonstration } from './demonstration';

const scene: WhiteboardDemonstration = {
  zones: [{ key: 'examples', label: '观察示例' }, { key: 'support', label: '过程提示' }, { key: 'independent', label: '独立完成' }],
  objects: [
    { key: 'leaf', label: '叶片', visual: 'leaf', zone: 'examples', role: 'evidence' },
    { key: 'flower', label: '花朵', visual: 'flower', zone: 'examples', role: 'evidence' },
    { key: 'steps', label: '步骤卡', detail: '观察、比较、归类', visual: 'card', zone: 'support', role: 'support' },
    { key: 'check', label: '检验清单', detail: '核对分类依据', visual: 'checklist', zone: 'independent', role: 'result' },
  ],
  relations: [{ key: 'reason', from: 'leaf', to: 'check', label: '核对依据' }],
};
const bind = (n: number) => ({ speechId: `speech-${n}`, speechAnchor: { quote: `讲解${n}` } });
const steps: DemonstrationStep[] = [
  { ...bind(1), operations: [{ type: 'reveal', keys: ['leaf', 'flower'], basis: '观察叶片和花朵的不同特征' }] },
  { ...bind(2), operations: [{ type: 'reveal', keys: ['steps'], basis: '用步骤卡提示分类过程' }] },
  { ...bind(3), operations: [{ type: 'move', keys: ['leaf'], toZone: 'independent', basis: '沿用已建立的依据进行分类' }] },
  { ...bind(4), operations: [{ type: 'reveal', keys: ['check'], basis: '保留检验依据' }, { type: 'withdraw', keys: ['steps'], basis: '独立完成时撤去过程提示' }, { type: 'connect', keys: ['reason'], basis: '仍需核对分类依据' }] },
];
const compile = (overrides: Partial<Parameters<typeof compileWhiteboardDemonstration>[0]> = {}) => compileWhiteboardDemonstration({
  id: 'demo', title: '从示例到独立分类', demonstration: scene, steps, exit: bind(5), ...overrides,
});
const snapshots = (result: ReturnType<typeof compile>) => result.actions.filter((a) => a.type === 'wb_draw_image').map((a) => ({
  action: a, svg: decodeURIComponent(a.src.slice(a.src.indexOf(',') + 1)),
}));
function actor(svg: string, key: string) { return svg.match(new RegExp(`<g data-scene-key="${key}"[^>]+>`))?.[0] ?? ''; }

describe('semantic teaching demonstrations', () => {
  it('preserves actors across movement and withdrawal without exposing future content', () => {
    const result = compile();
    expect(result.issues).toEqual([]);
    const frames = snapshots(result);
    expect(frames).toHaveLength(4);
    expect(new Set(frames.map((f) => f.action.elementId)).size).toBe(1);
    expect(frames[0].svg).not.toContain('data-scene-key="check"');
    expect(frames[0].svg).not.toContain('独立完成');
    expect(actor(frames[2].svg, 'leaf')).toContain('data-scene-transition="move"');
    expect(actor(frames[2].svg, 'leaf')).toContain('opacity="1"');
    expect(actor(frames[3].svg, 'steps')).toContain('data-scene-transition="withdraw"');
    expect(actor(frames[3].svg, 'steps')).toMatch(/ opacity="0">$/);
    expect(actor(frames[3].svg, 'leaf')).toContain('data-scene-transition="hold"');
    expect(frames[3].svg).toContain('核对依据');
    expect(result.actions.at(-1)).toMatchObject({ type: 'wb_close', ...bind(5) });
  });

  it('does not withdraw a necessary premise or invent missing relationship endpoints', () => {
    const result = compile({ steps: [steps[0], { ...bind(2), operations: [
      { type: 'withdraw', keys: ['leaf'], basis: '错误地删除已知条件' },
      { type: 'connect', keys: ['reason'], basis: '错误地连接未出现清单' },
    ] }] });
    expect(result.issues.join(' ')).toContain('不能作为支架撤去');
    expect(result.issues.join(' ')).toContain('缺少已显示端点');
    expect(actor(snapshots(result).at(-1)!.svg, 'leaf')).toMatch(/ opacity="1">$/);
  });

  it('fits four meaningful classification zones without shrinking text or deleting conditions', () => {
    const four: WhiteboardDemonstration = { zones: [
      { key: 'input', label: '待判断的例子' }, { key: 'yes', label: '监督学习' },
      { key: 'no', label: '无监督学习' }, { key: 'why', label: '判断依据' },
    ], objects: [
      { key: 'mail', label: '邮件样本', detail: '已标注垃圾与正常', visual: 'card', zone: 'input', role: 'evidence' },
      { key: 'profiles', label: '用户画像', detail: '只有行为特征，无类别标签', visual: 'person', zone: 'input', role: 'evidence' },
      { key: 'card', label: '判断步骤卡', detail: '先查标签，再查任务', visual: 'card', zone: 'why', role: 'support' },
      { key: 'check', label: '判断清单', detail: '先查标签，再查任务', visual: 'checklist', zone: 'why', role: 'result' },
    ] };
    const result = compile({ demonstration: four, steps: [
      { ...bind(1), operations: [{ type: 'reveal', keys: ['mail', 'profiles', 'card'], basis: '先看两组材料是否有已标注的类别' }] },
      { ...bind(2), operations: [{ type: 'move', keys: ['mail'], toZone: 'yes', basis: '已有标签的分类任务采用监督学习' },
        { type: 'move', keys: ['profiles'], toZone: 'no', basis: '没有类别标签时探索数据的结构' }] },
      { ...bind(3), operations: [{ type: 'withdraw', keys: ['card'], basis: '撤去临时提示，保留检查标准' },
        { type: 'reveal', keys: ['check'], basis: '撤去临时提示，保留检查标准' }] },
    ] });
    expect(result.issues).toEqual([]);
    const frames = snapshots(result);
    expect(frames).toHaveLength(3);
    expect(frames[2].svg.replace(/<[^>]+>/g, '')).toContain('只有行为特征，无类别标签');
    expect(frames[2].svg).not.toMatch(/font-size="(?:1\d|2[0-3])"/);
    // The second example must not take a diagonal shortcut through the first
    // example's condition text while crossing the intermediate category.
    for (const key of ['mail', 'profiles']) {
      const pose = actor(frames[1].svg, key);
      const fromY = Number(pose.match(/data-from-y="([^"]+)"/)![1]);
      const toY = Number(pose.match(/transform="translate\([^ ]+ ([^)]+)\)"/)![1]);
      expect(toY).toBe(fromY);
    }
  });

  it('retains full readable content and a true capacity diagnosis when animation cannot fit', () => {
    const fullDetail = '这是一段必须保留的很长的必要条件。'.repeat(5);
    const oversized = structuredClone(scene);
    oversized.objects[0].detail = fullDetail;
    const result = compile({ demonstration: oversized });
    expect(result.issues.join(' ')).toContain('超出连续场景容量');
    expect(result.actions.some((a) => a.type === 'wb_draw_text')).toBe(true);
    expect(result.actions.filter((a) => a.type === 'wb_draw_text').every((a) => (a.fontSize ?? 0) >= 24)).toBe(true);
    expect(result.actions.some((a) => a.type === 'wb_draw_text' && a.content.includes(fullDetail))).toBe(true);
    expect(oversized.objects[0].detail).toBe(fullDetail);
  });

  it('keeps connector endpoint motion in the same snapshot and never rewrites an existing actor', () => {
    const result = compile({ steps: [steps[0], { ...bind(2), operations: [
      { type: 'reveal', keys: ['check'], basis: '建立检验关系' }, { type: 'connect', keys: ['reason'], basis: '核对依据' },
    ] }, steps[2]] });
    const frames = snapshots(result);
    const path = frames[2].svg.match(/<path d="(M [^"]+)" data-from-d="([^"]+)"/);
    expect(path).toBeTruthy();
    expect(path![1]).not.toBe(path![2]);
    expect(actor(frames[2].svg, 'relation:reason')).toContain('data-scene-transition="move"');
  });

  it('parses data contracts without silently pruning invalid facts or references', () => {
    expect(parseWhiteboardDemonstration(scene)).toEqual(scene);
    expect(parseWhiteboardDemonstration({ ...scene, objects: [...scene.objects, scene.objects[0]] })).toBeUndefined();
    expect(parseWhiteboardDemonstration({ ...scene, relations: [{ key: 'bad', from: 'leaf', to: 'missing' }] })).toBeUndefined();
    expect(parseDemonstrationOperations([{ type: 'move', keys: ['leaf'], basis: '分类' }])).toBeUndefined();
    expect(parseDemonstrationOperations([{ type: 'withdraw', keys: ['steps'], basis: '' }])).toBeUndefined();
    expect(parseDemonstrationOperations(steps[2].operations)).toEqual(steps[2].operations);
  });

  it('escapes model text instead of accepting executable SVG', () => {
    const changed = structuredClone(scene);
    changed.objects[0].label = '<script>alert(1)</script>';
    const result = compile({ demonstration: changed });
    expect(snapshots(result)[0].svg).not.toContain('<script>');
    expect(snapshots(result)[0].svg).toContain('&lt;script&gt;');
  });
});
