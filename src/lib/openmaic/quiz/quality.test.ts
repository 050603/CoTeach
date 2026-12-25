import { describe, expect, it } from 'vitest';
import type { SceneOutline } from '@openmaic/lib/types/generation';
import { compileAuthoredQuizQuestions, normalizeQuizQuestions, selectQuizFormats, withGeneratedQuizQuestionCounts } from './quality';

describe('quiz quality normalization', () => {
  it('publishes the actual quiz count without changing the planning estimate source', () => {
    const outline: SceneOutline = {
      id: 'check', type: 'quiz' as const, title: '测验', description: '', keyPoints: [], order: 1,
      quizConfig: { questionCount: 3, questionCountRange: { min: 2, max: 4 }, difficulty: 'medium' as const, questionTypes: ['single' as const] },
    };
    const updated = withGeneratedQuizQuestionCounts([outline], [{
      outlineId: 'check', content: { type: 'quiz', questions: [
        { id: 'q1', type: 'single' as const, question: '第一题' },
        { id: 'q2', type: 'single' as const, question: '第二题' },
      ] },
    }]);
    expect(updated[0]?.quizConfig?.questionCount).toBe(2);
    expect(updated[0]?.quizConfig?.generatedQuestionCount).toBe(2);
    expect(outline.quizConfig?.questionCount).toBe(3);
  });
  it('normalizes a true-false alias into a renderable single choice', () => {
    const result = normalizeQuizQuestions([{ type: 'judgment', question: '文本分类只能处理英文。', answer: false, analysis: '文本分类可以处理多种语言，关键在于数据和处理方法。' }]);
    expect(result.questions[0]).toMatchObject({ type: 'single', format: 'true_false', answer: ['false'] });
    expect(result.questions[0]?.options).toHaveLength(2);
  });

  it('normalizes matching pairs into a locally gradable drag response', () => {
    const result = normalizeQuizQuestions([{
      type: 'matching',
      question: '关联数据角色与用途',
      pairs: [
        { left: '训练集', right: '学习参数' },
        { left: '测试集', right: '独立评估' },
      ],
    }]);
    expect(result.questions[0]).toMatchObject({
      type: 'matching',
      format: 'matching',
      hasAnswer: true,
      answer: ['L1:R1', 'L2:R2'],
    });
    expect(result.questions[0]?.matchingPairs).toHaveLength(2);
    expect(result.issues).toEqual([]);
  });

  it('repairs an incomplete matching item as a one-line fill blank instead of an essay', () => {
    const result = normalizeQuizQuestions([{ type: 'matching', question: '关联概念与例子', pairs: [{ left: '分类', right: '垃圾邮件识别' }] }]);
    expect(result.questions[0]).toMatchObject({ type: 'short_answer', format: 'fill_blank', hasAnswer: false });
    expect(result.questions[0]?.question).toContain('最关键的一组对应关系');
  });

  it('repairs malformed choice questions instead of storing an ungradable choice', () => {
    const result = normalizeQuizQuestions([{ type: 'single', question: '哪个描述正确？', options: ['A', 'B'] }]);
    expect(result.questions[0]).toMatchObject({ type: 'short_answer', format: 'fill_blank' });
    expect(result.questions[0]?.question).toContain('只填写关键概念');
    expect(result.questions[0]?.commentPrompt).toBeTruthy();
  });

  it('adds analysis and maps label answers to stable option values', () => {
    const result = normalizeQuizQuestions([{ type: 'single', question: '选择生活中的文本分类例子', options: ['垃圾邮件识别', '调节屏幕亮度'], correctAnswer: '垃圾邮件识别' }]);
    expect(result.questions[0]?.answer).toEqual(['A']);
    expect(result.questions[0]?.analysis?.length).toBeGreaterThan(12);
  });

  it('flags ambiguous choice keys and invalid true-false answers', () => {
    const result = normalizeQuizQuestions([
      { type: 'single', question: '哪项正确？', options: [{ value: 'A', label: '甲' }, { value: 'A', label: '乙' }], answer: ['A', 'B'] },
      { type: 'true_false', format: 'true_false', question: '该说法正确。', answer: '不确定' },
    ]);
    expect(result.issues).toEqual(expect.arrayContaining([
      expect.stringContaining('choice options must have unique values and labels'),
      expect.stringContaining('true_false must provide one explicit boolean answer'),
    ]));
  });

  it('preserves valid knowledge-point attribution without synthesizing missing labels', () => {
    const result = normalizeQuizQuestions([
      { id: 'q1', type: 'single', question: '题目一', options: ['A', 'B'], answer: 'A', knowledgePointIds: ['kp-1', 'outside'] },
      { id: 'q2', type: 'single', question: '题目二', options: ['A', 'B'], answer: 'A' },
    ], {
      allowedKnowledgePointIds: ['kp-1', 'kp-2'],
    });

    expect(result.questions[0]?.knowledgePointIds).toEqual(['kp-1']);
    expect(result.questions[1]?.knowledgePointIds).toEqual([]);
    expect(result.issues).toEqual(expect.arrayContaining([
      expect.stringContaining('outside the allowed section: outside'),
      expect.stringContaining('missing explicit knowledgePointIds'),
    ]));
  });

  it('flags a fill-blank label that does not contain an actual blank', () => {
    const result = normalizeQuizQuestions([{
      id: 'q1',
      type: 'fill_blank',
      format: 'fill_blank',
      question: '解释训练集与测试集的区别。',
      knowledgePointIds: ['kp-role'],
    }], { allowedKnowledgePointIds: ['kp-role'] });
    expect(result.questions[0]?.format).toBe('fill_blank');
    expect(result.issues).toContain('question 1: fill_blank stem has no explicit blank slot');
  });

  it('accepts a concise fill blank with an explicit slot', () => {
    const result = normalizeQuizQuestions([{
      id: 'q1',
      type: 'fill_blank',
      format: 'fill_blank',
      question: '测试集用于____模型在新数据上的表现。',
      knowledgePointIds: ['kp-role'],
    }], { allowedKnowledgePointIds: ['kp-role'] });
    expect(result.issues).toEqual([]);
  });

  it('preserves explicit teaching-unit attribution through later quality passes', () => {
    const result = normalizeQuizQuestions([{
      id: 'q1',
      type: 'judgment',
      question: '测试集可以反复用于调参。',
      answer: false,
      knowledgePointIds: ['kp-test'],
      teachingUnitIds: ['unit-isolation', 'unit-leakage'],
    }]);

    expect(result.questions[0]?.teachingUnitIds).toEqual(['unit-isolation', 'unit-leakage']);
  });

  it('treats requested assessment forms as a strict allowlist', () => {
    expect(selectQuizFormats({
      objectiveText: '比较两种分类结果并应用到校园情境', difficulty: 'medium', questionCount: 3, requested: ['single'],
    })).toEqual(['single']);
    expect(selectQuizFormats({
      objectiveText: '比较两种分类结果并应用到校园情境', difficulty: 'medium', questionCount: 3,
    })).toEqual(['multiple', 'scenario_task']);
    expect(selectQuizFormats({
      objectiveText: '匹配术语与对应含义', difficulty: 'easy', questionCount: 2, requested: ['single', 'matching'],
    })).toEqual(['single', 'matching']);
    expect(selectQuizFormats({
      objectiveText: '匹配术语与对应含义', difficulty: 'easy', questionCount: 2,
    })).toEqual(['single', 'true_false']);
  });
});


describe('bounded matching in new section assessments', () => {
  const pairs = Array.from({ length: 12 }, (_, index) => ({
    leftId: `l${index}`, left: `方法[${index}]`, rightId: `r${18 - index}`, right: `操作[${index}]`,
  }));
  const draft = { type: 'matching', question: '将方法与其操作配对。', pairs, analysis: '根据每种操作的对象和条件判断。' };
  const workload = { maxItems: 1 };
  it('preserves previous 12-pair drafts and keeps an in-budget new question intact', () => {
    expect(compileAuthoredQuizQuestions([draft])[0].answer).toHaveLength(12);
    const short = { ...draft, pairs: pairs.slice(5, 11) };
    expect(compileAuthoredQuizQuestions([short], workload)).toEqual(compileAuthoredQuizQuestions([short]));
    expect(() => compileAuthoredQuizQuestions([short, short], workload)).toThrow('exceeds the adopted section plan');
  });
  it('recovers complete pairs only when the author identifies the assessed subset', () => {
    const selected = pairs.filter((_, index) => index % 3 === 1);
    const item = compileAuthoredQuizQuestions([{ ...draft, assessedLeftIds: selected.map(pair => pair.leftId) }], workload)[0];
    expect(item.matchingPairs).toEqual(selected);
    expect(item.answer).toEqual(selected.map(pair => `${pair.leftId}:${pair.rightId}`));
    expect(draft.pairs).toHaveLength(12);
    expect(() => compileAuthoredQuizQuestions([draft], workload)).toThrow('2–6');
    expect(() => compileAuthoredQuizQuestions([{ ...draft, assessedLeftIds: ['l1', 'missing'] }], workload)).toThrow('conflicts');
    expect(() => compileAuthoredQuizQuestions([{ ...draft, assessedLeftIds: ['l3', 'l3'] }], workload)).toThrow('unambiguous');
    expect(() => compileAuthoredQuizQuestions([{ ...draft, assessedLeftIds: ['l1', 'l2'], analysis: '操作[0]用于第一项。' }], workload)).toThrow('feedback');
  });
});

describe('explicit matching keys across independently ordered columns', () => {
  const item = { type: 'matching', question: '将城市与所在国家配对。', pairs: [
    { left: '开罗', leftId: 'a', right: '法国', rightId: 'one' },
    { left: '巴黎', leftId: 'b', right: '日本', rightId: 'two' },
    { left: '东京', leftId: 'c', right: '埃及', rightId: 'three' },
  ], answer: ['c:two', 'a:three', 'b:one'] };
  it('keeps text, ids, grading and a second normalization in agreement', () => {
    const draft = compileAuthoredQuizQuestions([item], { maxItems: 1 })[0];
    for (const quiz of [draft, normalizeQuizQuestions([item]).questions[0], normalizeQuizQuestions([draft]).questions[0]]) {
      expect(quiz.answer).toEqual(['a:three', 'b:one', 'c:two']);
      expect(quiz.matchingPairs?.map(pair => [pair.left, pair.right])).toEqual([
        ['开罗', '埃及'], ['巴黎', '法国'], ['东京', '日本'],
      ]);
    }
    expect(item.pairs[0].right).toBe('法国');
  });
  it.each([['a:one', 'b:one', 'c:two'], ['a:one', 'b:two', 'z:three'], ['c:one', 'c:two', 'a:three']])(
    'does not infer a key from row order on conflict %s %s %s', (...answer) => {
      expect(() => compileAuthoredQuizQuestions([{ ...item, answer }])).toThrow('matching answer');
      expect(normalizeQuizQuestions([{ ...item, answer }]).questions[0].type).not.toBe('matching');
    });
});
