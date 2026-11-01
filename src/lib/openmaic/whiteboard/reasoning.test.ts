import { describe, expect, it } from 'vitest';
import { compileWhiteboardReasoning, parseWhiteboardReasoning, type WhiteboardReasoning,
  type WhiteboardTeachingIntent, normalizeReasoningLatex } from './reasoning';
import { auditWhiteboardLayout } from './layout';
import { projectWhiteboardActions } from './projection';

const teaching: WhiteboardTeachingIntent = { question: '两边为什么都要减去三？', reason: '看见保持等式成立的同一运算',
  representation: 'formula-derivation', sourceBasis: ['等式两边同时减去同一个数，等式仍然成立。'] };
const at = (quote: string) => ({ speechId: 'speech', speechAnchor: { quote, occurrence: 0 } });
const reasoning: WhiteboardReasoning = { objects: [
  { key: 'given', kind: 'text', role: 'condition', content: '已知：2x + 3 = 7' },
  { key: 'subtract', kind: 'formula', role: 'step', latex: '2x+3-3=7-3', basis: '等式两边同时减去 3', dependsOn: ['given'] },
  { key: 'result', kind: 'formula', role: 'conclusion', latex: 'x=2', basis: '化简后，两边同除以 2', dependsOn: ['subtract'] },
] };
const steps = ['given', 'subtract', 'result'].map((key) => ({ reveal: [key], ...at(key) }));
const compile = (board = reasoning, sequence = steps) => compileWhiteboardReasoning({ id: 'board', title: '解方程',
  teaching, reasoning: board, steps: sequence, exit: at('return'),
  formulaMeasurements: { '2x+3-3=7-3': { width: 280, height: 40 }, 'x=2': { width: 70, height: 40 } } });

describe('progressive teacher reasoning boards', () => {
  it('reveals source conditions, justified transformations and the conclusion at separate anchors', () => {
    const result = compile();
    expect(result.issues).toEqual([]);
    const first = projectWhiteboardActions(result.actions.filter((action) => action.speechAnchor.quote === 'given'));
    expect(first.some((element) => element.type === 'text' && element.content.includes('已知'))).toBe(true);
    expect(first.some((element) => element.type === 'latex')).toBe(false);
    const formulas = result.actions.filter((action) => action.type === 'wb_draw_latex');
    expect(formulas.find((action) => action.latex === 'x=2')?.speechAnchor.quote).toBe('result');
    expect(formulas.find((action) => action.latex === 'x=2')?.width).toBe(70);
    expect(result.actions.at(-1)).toMatchObject({ type: 'wb_close', speechAnchor: { quote: 'return' } });
    expect(result.actions.every((action) => !('reveal' in action) && !('emphasize' in action))).toBe(true);
  });

  it('preserves full readable code as a native object', () => {
    const result = compile({ objects: [
      { key: 'given', kind: 'text', role: 'condition', content: '当 i < n 时继续' },
      { key: 'subtract', kind: 'code', role: 'step', code: 'while i < n:\n    i += 1', language: 'python', dependsOn: ['given'] },
      { key: 'result', kind: 'text', role: 'conclusion', content: '退出时 i >= n', dependsOn: ['subtract'] },
    ] });
    expect(result.issues).toEqual([]);
    const code = result.actions.find((action) => action.type === 'wb_draw_code');
    expect(code).toMatchObject({ fontSize: 24, code: 'while i < n:\n    i += 1' });
  });

  it('evolves code in a fixed reserved region and restores each earlier version when seeking', () => {
    const firstCode = 'total = 0\nfor n in values:\n    total += n';
    const nextCode = 'total = 0\nfor n in values:\n    if n > 0:\n        total += n';
    const result = compile({ objects: [
      { key: 'given', kind: 'text', role: 'condition', content: '只累计正数' },
      { key: 'subtract', kind: 'code', role: 'step', language: 'python', code: firstCode, dependsOn: ['given'] },
      { key: 'result', kind: 'code', role: 'conclusion', language: 'python', code: nextCode,
        dependsOn: ['subtract'], replaces: 'subtract' },
    ] });
    expect(result.issues).toEqual([]);
    const codeActions = result.actions.filter((action) => action.type === 'wb_draw_code');
    expect(codeActions).toHaveLength(2);
    expect(codeActions[0].elementId).toBe(codeActions[1].elementId);
    expect(codeActions[0].height).toBe(codeActions[1].height);
    expect(codeActions[0].y).toBe(codeActions[1].y);
    const earlier = projectWhiteboardActions(result.actions.filter((action) => action.speechAnchor.quote !== 'result'));
    const later = projectWhiteboardActions(result.actions);
    expect(earlier.filter((element) => element.type === 'code').map((element) => element.lines.map((line) => line.content).join('\n'))).toEqual([firstCode]);
    expect(later.filter((element) => element.type === 'code').map((element) => element.lines.map((line) => line.content).join('\n'))).toEqual([nextCode]);
  });

  it('measures the full board and paginates with only known premises and immediate intermediate results', () => {
    const board: WhiteboardReasoning = { objects: [
      { key: 'condition', kind: 'text', role: 'condition', content: '给定条件' },
      ...Array.from({ length: 9 }, (_, index) => ({ key: `s${index}`, kind: 'text' as const,
        role: index === 8 ? 'conclusion' as const : 'step' as const,
        content: `第 ${index + 1} 次变换保留完整条件与真实关系`, basis: '依据前一步结果继续', dependsOn: [index ? `s${index - 1}` : 'condition'] })),
    ] };
    const sequence = board.objects.map((item) => ({ reveal: [item.key], ...at(item.key) }));
    const result = compile(board, sequence);
    expect(result.issues).toEqual([]);
    expect(result.actions.filter((action) => action.type === 'wb_clear').length).toBeGreaterThan(1);
    expect(new Set(result.actions.map((action) => action.id)).size).toBe(result.actions.length);
    const speech = { id: 'speech', type: 'speech' as const, text: `${board.objects.map((item) => item.key).join('。')}。return` };
    expect(auditWhiteboardLayout([...result.actions, speech])).toEqual([]);
    const lastClear = result.actions.findLastIndex((action) => action.type === 'wb_clear');
    const lastPage = projectWhiteboardActions(result.actions.slice(lastClear));
    expect(lastPage.some((element) => element.type === 'text' && element.content.includes('给定条件'))).toBe(true);
    expect(result.actions.some((action) => 'elementId' in action && action.elementId === 'board:reasoning:s8'
      && action.speechAnchor.quote !== 's8')).toBe(false);
  });

  it('diagnoses early answers, missing predecessors and unmeasured formulas without claiming success', () => {
    const early = compile(reasoning, [{ reveal: ['given', 'subtract', 'result'], ...at('given') }]);
    expect(early.issues).toContain('推演结论在第一步提前展示，尚未展开必要过程');
    expect(early.actions).toEqual([]);
    const reversed = compile(reasoning, [steps[1], steps[0], steps[2]]);
    expect(reversed.issues.some((issue) => issue.includes('先于必要条件'))).toBe(true);
    const unmeasured = compileWhiteboardReasoning({ id: 'board', title: '公式', reasoning, steps, exit: at('return') });
    expect(unmeasured.issues.some((issue) => issue.includes('缺少实际渲染度量'))).toBe(true);
    expect(unmeasured.actions.some((action) => action.type === 'wb_draw_latex')).toBe(false);
  });

  it('rejects dangling references and malformed objects as one declaration', () => {
    expect(parseWhiteboardReasoning({ objects: [{ ...reasoning.objects[1], dependsOn: ['missing'] }] })).toBeUndefined();
    expect(parseWhiteboardReasoning({ objects: [reasoning.objects[0], reasoning.objects[0]] })).toBeUndefined();
    expect(parseWhiteboardReasoning(reasoning)).toEqual(reasoning);
  });

  it('decodes only a consistent extra LaTeX JSON layer and preserves legitimate row breaks', () => {
    const intended = String.raw`\begin{aligned}S&=a+b\\S&=b+a\end{aligned}`;
    const overescaped = intended.replace(/\\/g, '\\\\');
    expect(normalizeReasoningLatex(overescaped)).toBe(intended);
    expect(normalizeReasoningLatex(intended)).toBe(intended);
    expect(normalizeReasoningLatex(String.raw`\frac{a}{b}`)).toBe(String.raw`\frac{a}{b}`);
    expect(normalizeReasoningLatex(String.raw`a+b\\c+d`)).toBe(String.raw`a+b\\c+d`);
  });

  it('brings back an earlier necessary result even when the next step fits on the current board', () => {
    const objects: WhiteboardReasoning['objects'] = [
      { key: 'given', kind: 'text', role: 'condition', content: '已知条件' },
      { key: 'old', kind: 'text', role: 'step', content: '需要在最后使用的结果', basis: '从条件推得', dependsOn: ['given'] },
      { key: 'filler', kind: 'text', role: 'step', content: '另一段必要分析', basis: '解释分析依据', dependsOn: ['given'] },
      { key: 'later', kind: 'text', role: 'step', content: '进入下一阶段', dependsOn: ['given'] },
      { key: 'answer', kind: 'text', role: 'conclusion', content: '使用前一板的结果得出结论', dependsOn: ['old'] },
    ];
    const result = compile({ objects }, objects.map((object) => ({ reveal: [object.key], ...at(object.key) })));
    expect(result.issues).toEqual([]);
    const beforeAnswer = result.actions.findIndex((action) => action.type === 'wb_draw_text'
      && action.elementId === 'board:reasoning:answer');
    const visible = projectWhiteboardActions(result.actions.slice(0, beforeAnswer));
    expect(visible.some((element) => element.type === 'text' && element.content.includes('需要在最后使用的结果'))).toBe(true);
  });

  it('keeps the active code region when a later edit refers to the original version', () => {
    const objects: WhiteboardReasoning['objects'] = [
      { key: 'v1', kind: 'code', role: 'condition', language: 'python', code: 'total = 1' },
      { key: 'v2', kind: 'code', role: 'step', language: 'python', code: 'total = 2', replaces: 'v1', dependsOn: ['v1'] },
      { key: 'v3', kind: 'code', role: 'conclusion', language: 'python', code: 'total = 3', replaces: 'v1', dependsOn: ['v2'] },
    ];
    const result = compile({ objects }, objects.map((object) => ({ reveal: [object.key], ...at(object.key) })));
    expect(result.issues).toEqual([]);
    const versions = result.actions.filter((action) => action.type === 'wb_draw_code');
    expect(versions).toHaveLength(3);
    expect(new Set(versions.map((action) => action.y)).size).toBe(1);
    expect(new Set(versions.map((action) => action.elementId)).size).toBe(1);
  });

  it('moves a code edit to a fresh board when its explanation would cover another retained step', () => {
    const objects: WhiteboardReasoning['objects'] = [
      { key: 'code0', kind: 'code', role: 'condition', language: 'python',
        code: 'total = 0\nfor value in [2, 3]:\n    total = total + value', basis: '题目给出的累加代码。' },
      { key: 'first', kind: 'text', role: 'step', content: '第 1 轮：value=2，旧 total=0；0+2=2，写回 total=2',
        basis: '先计算右边旧 total=0 加 value=2，再把结果写回 total。', dependsOn: ['code0'] },
      { key: 'second', kind: 'text', role: 'step', content: '第 2 轮：value=3，旧 total=2；2+3=5，写回 total=5',
        basis: '第二轮读取上一轮写回的 total=2，再加 value=3。', dependsOn: ['first'] },
      { key: 'wrongCode', kind: 'code', role: 'step', language: 'python', replaces: 'code0',
        code: 'total = 0\nfor value in [2, 3]:\n    total = value',
        basis: '把循环体从 total = total + value 改为 total = value。', dependsOn: ['code0'] },
      { key: 'conclusion', kind: 'text', role: 'conclusion', content: '错误写法第 2 轮：旧值 2 被 3 覆盖，最终 total=3，不是 5。',
        basis: 'total = value 不读取旧 total，只保留当前 value。', dependsOn: ['wrongCode', 'second'] },
    ];
    const result = compile({ objects }, objects.map((object) => ({ reveal: [object.key], ...at(object.key) })));
    expect(result.issues).toEqual([]);
    const speech = { id: 'speech', type: 'speech' as const, text: `${objects.map((item) => item.key).join('。')}。return` };
    expect(auditWhiteboardLayout([...result.actions, speech])).toEqual([]);
    const lastClear = result.actions.findLastIndex((action) => action.type === 'wb_clear');
    const last = projectWhiteboardActions(result.actions.slice(lastClear));
    expect(last.filter((element) => element.type === 'code').map((element) => element.lines.map((line) => line.content).join('\n')))
      .toEqual(['total = 0\nfor value in [2, 3]:\n    total = value']);
  });
});
