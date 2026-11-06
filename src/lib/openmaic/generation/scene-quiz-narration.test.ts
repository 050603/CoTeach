import { describe, expect, it, vi } from 'vitest';
import type { GeneratedQuizContent, SceneOutline } from '@openmaic/lib/types/generation';
import { addPageTimingPauses } from './activity-gate';
import { generateSceneActions, generateSceneContent } from './scene-generator';

const outline = {
  id: 'quiz', type: 'quiz', title: '第一节 · 节末小测', order: 2,
  description: '检验抽样偏差的判断依据', keyPoints: ['判断抽样偏差'],
  timingPlan: { studentActivitySec: 80, transitionSec: 3, targetUnits: 200, unit: 'cjk-char' },
} as SceneOutline;

const content = { questions: [{
  id: 'q1', type: 'single', question: '哪种方式减少选择偏差？',
  options: [{ value: 'A', label: '随机抽取' }, { value: 'B', label: '只问熟人' }],
  answer: ['A'], analysis: '随机抽取让总体成员获得入样机会。',
}] } as GeneratedQuizContent;

describe('three-phase quiz narration', () => {
  it('uses actual neighboring narration and question explanations in one authoring call', async () => {
    const ai = vi.fn().mockResolvedValue(JSON.stringify([
      { type: 'text', phase: 'intro', content: '这一节的内容我们已经学习完了，接下来做个小测，看看自己理解得怎么样。请根据刚才所学独立作答。' },
      { type: 'text', phase: 'review-guidance', content: '解析显示后，对照检查判断依据，读完后确认理解。' },
      { type: 'text', phase: 'handoff', content: '入样的判断还要联系结果的解释。接下来进入实验设计。' },
    ]));

    const actions = await generateSceneActions(outline, content, ai, {
      quizNarrationContext: JSON.stringify({
        precedingSection: [{ actualNarration: ['抽样方式决定谁有机会进入样本。'] }],
        nextPage: { actualOpening: '实验设计首先要控制其他因素。' },
      }),
    });
    const timed = addPageTimingPauses(outline, actions);

    expect(ai).toHaveBeenCalledTimes(1);
    expect(ai.mock.calls[0][0]).toContain('review-guidance');
    expect(ai.mock.calls[0][0]).toContain('First acknowledge that the learner has just finished this section, then explicitly introduce a short quiz to check their understanding');
    expect(ai.mock.calls[0][0]).toContain('Do not open abruptly with an instruction such as “请独立作答”');
    expect(ai.mock.calls[0][1]).toContain('随机抽取让总体成员获得入样机会');
    expect(ai.mock.calls[0][1]).toContain('实验设计首先要控制其他因素');
    expect(ai.mock.calls[0][1]).toContain('三段口播共用约 200');
    expect(ai.mock.calls[0][1]).toContain('不设段落比例或句数配额');
    expect(ai.mock.calls[0][1]).not.toContain('答题前约 40');
    expect(ai.mock.calls[0][1]).not.toContain('确认理解后约 120');
    expect(actions.map((action) => action.type === 'speech' ? action.quizNarrationPhase : undefined))
      .toEqual(['intro', 'review-guidance', 'handoff']);
    expect(timed.flatMap((action) => action.type === 'speech' && 'activityPausePurpose' in action
      ? [action.activityPausePurpose] : [])).toEqual(['quiz-submit', 'quiz']);
  });

  it('authors questions and phase narration together, then compiles gates without a second model request', async () => {
    const page = { ...outline, knowledgePointIds: ['sampling'], quizConfig: {
      questionCount: 1, difficulty: 'medium' as const, questionTypes: ['single' as const],
    } };
    const question = { ...content.questions[0], knowledgePointIds: ['sampling'] };
    const phaseNarration = [
      { type: 'text', phase: 'intro', content: '这一节我们已经学完了，现在通过一个小测检查理解。请根据刚才所学独立判断。' },
      { type: 'text', phase: 'review-guidance', content: '请等解析显示后核对依据，再确认理解。' },
      { type: 'text', phase: 'handoff', content: '抽样之外，还需要控制实验条件。' },
    ];
    const ai = vi.fn().mockResolvedValue(JSON.stringify({ questions: [question], phaseNarration }));
    const generated = await generateSceneContent(page, ai, { singlePassQuiz: true,
      quizNarrationContext: '先前已讲入样机会，接下来讲实验控制。' });
    expect(generated).toMatchObject({ phaseNarration });
    const actions = await generateSceneActions(page, generated as GeneratedQuizContent, ai);
    expect(ai).toHaveBeenCalledOnce();
    expect(ai.mock.calls[0][0]).toContain('First acknowledge that the learner has just finished this section, then explicitly introduce a short quiz to check their understanding');
    expect(ai.mock.calls[0][0]).toContain('Do not open abruptly with an instruction such as “请独立作答”');
    const gates = addPageTimingPauses(page, actions).flatMap((action) => action.type === 'speech'
      && 'activityPausePurpose' in action ? [action.activityPausePurpose] : []);
    expect(gates).toEqual(['quiz-submit', 'quiz']);
    expect(ai.mock.calls[0][1]).toContain('先前已讲入样机会');
  });

  it.each([
    ['absent', undefined], ['null', null], ['wrong shape', {}],
    ['encoded array', JSON.stringify([
      { type: 'text', phase: 'intro', content: '请作答。' },
      { type: 'text', phase: 'review-guidance', content: '检查依据。' },
      { type: 'text', phase: 'handoff', content: '进入下一节。' },
    ])],
    ['incomplete', [{ type: 'text', phase: 'intro', content: '请作答。' }]],
    ['invalid text', [
      { type: 'text', phase: 'intro', content: '请作答。' },
      { type: 'text', phase: 'review-guidance', content: null },
      { type: 'text', phase: 'handoff', content: '进入下一节。' },
    ]],
  ])('retains authored questions with %s phase narration and repairs only actions', async (_label, phaseNarration) => {
    const page = { ...outline, knowledgePointIds: ['sampling'], quizConfig: {
      questionCount: 1, difficulty: 'medium' as const, questionTypes: ['single' as const],
    } };
    const question = { ...content.questions[0], knowledgePointIds: ['sampling'] };
    const ai = vi.fn().mockResolvedValue(JSON.stringify({ questions: [question], phaseNarration }));
    const generated = await generateSceneContent(page, ai, { singlePassQuiz: true }) as GeneratedQuizContent;
    expect(generated.questions[0]).toMatchObject({ id: question.id, question: question.question,
      options: question.options, answer: question.answer, analysis: question.analysis });
    expect(generated.phaseNarration).toBeUndefined();
    expect(generated.qualityDiagnostics).toContainEqual(expect.stringContaining('missing or invalid phase narration'));
    expect(ai).toHaveBeenCalledOnce();
    const actionsCall = vi.fn().mockResolvedValue(JSON.stringify([
      { type: 'text', phase: 'intro', content: '这一节已学完，请独立完成小测检查理解。' },
      { type: 'text', phase: 'review-guidance', content: '对照解析检查判断依据。' },
      { type: 'text', phase: 'handoff', content: '接下来进入实验设计。' },
    ]));
    const actions = await generateSceneActions(page, generated, actionsCall);
    expect(actions.map((action) => action.type === 'speech' ? action.quizNarrationPhase : undefined))
      .toEqual(['intro', 'review-guidance', 'handoff']);
    expect(actionsCall).toHaveBeenCalledOnce();
    expect(actionsCall.mock.calls[0][1]).toContain(question.question);
    expect(generated.questions[0]).toMatchObject({ question: question.question, answer: question.answer });
    expect(ai).toHaveBeenCalledOnce();
  });

  it('rejects an incomplete phase response rather than synthesizing feedback', async () => {
    const ai = vi.fn().mockResolvedValue(JSON.stringify([
      { type: 'text', phase: 'intro', content: '请独立作答。' },
      { type: 'text', phase: 'handoff', content: '进入下一节。' },
    ]));
    await expect(generateSceneActions(outline, content, ai)).rejects.toThrow('expected intro, review-guidance, handoff');
    expect(ai).toHaveBeenCalledTimes(1);
  });
});
