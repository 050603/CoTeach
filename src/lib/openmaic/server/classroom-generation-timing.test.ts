import { describe, expect, it } from 'vitest';
import type { SceneOutline } from '@openmaic/lib/types/generation';
import {
  createTtsVoiceTimingCalibration,
  registerTtsVoiceTimingCalibration,
} from '@openmaic/lib/audio/tts-timing';
import { attachTtsTimingPlans, normalizeSceneOutlinesForGeneration, reconcileGeneratedQuizTiming } from './classroom-generation';
import { prepareVideoTimingRequests } from './video-timing-plan';

const selection = {
  providerId: 'qwen-tts',
  modelId: 'qwen3-tts-flash',
  voiceId: 'Serena',
  speed: 1.8,
  language: 'zh-CN',
};

function outline(overrides: Partial<SceneOutline>): SceneOutline {
  return {
    id: 'page-1',
    type: 'slide',
    title: 'Concept',
    description: 'Explain the concept with one example.',
    keyPoints: ['definition', 'example'],
    estimatedDuration: 180,
    targetDurationSec: 180,
    order: 0,
    audience: 'student',
    ttsPolicy: 'target-duration',
    ...overrides,
  };
}

describe('attachTtsTimingPlans', () => {
  it('projects the authoritative display groups when an external outline contains stale compatibility text', () => {
    const input = outline({ keyPoints: ['过时的合并段落'], displayGroups: [{ kind: 'labeled-rows', rows: [
      { label: '难点', content: '判断准确性' }, { label: '适用', content: '各次状态独立' },
    ] }] });
    const [normalized] = normalizeSceneOutlinesForGeneration([input]);
    expect(normalized.keyPoints).toEqual(['难点：判断准确性', '适用：各次状态独立']);
    expect(normalized.displayGroups).toEqual(input.displayGroups);
    expect(input.keyPoints).toEqual(['过时的合并段落']);
  });
  it('infers an unspecified one-question quiz without stealing lecture time or filling feedback', () => {
    const pages = normalizeSceneOutlinesForGeneration([
      outline({ id: 'teaching', targetDurationSec: 70, estimatedDuration: 70 }),
      outline({ id: 'quiz', type: 'quiz', targetDurationSec: undefined, estimatedDuration: undefined,
        quizConfig: { questionCount: 1, difficulty: 'easy', questionTypes: ['single'] } }),
    ]);
    const [teaching, quiz] = attachTtsTimingPlans(pages, selection);
    expect(teaching.targetDurationSec).toBe(70);
    expect(quiz.timingPlan!.activityTargetDurationSec).toBeLessThan(180);
    expect(quiz.timingPlan!.narrationSec).toBeLessThan(60);
    expect(quiz.timingPlan!.studentActivitySec).toBeGreaterThan(quiz.timingPlan!.narrationSec!);
    expect(quiz.timingPlan!.targetDurationSec + quiz.timingPlan!.studentActivitySec! + quiz.timingPlan!.transitionSec!).toBe(quiz.timingPlan!.activityTargetDurationSec);
  });

  it('reserves normalized video playback before speech, interaction and transition without double counting feedback', () => {
    const [planned] = attachTtsTimingPlans([outline({
      type: 'interactive', widgetType: 'code', targetDurationSec: 180,
      mediaGenerations: [
        { type: 'video', elementId: 'v1', prompt: '实验过程', duration: 10 },
        { type: 'video', elementId: 'v2', prompt: '对照实验' },
        { type: 'image', elementId: 'i1', prompt: '示意图', duration: 40 },
      ],
    })], selection, 'seedance');
    expect(planned.mediaGenerations?.slice(0, 2)).toMatchObject([
      { duration: 10, videoProviderId: 'seedance', durationSource: 'requested' },
      { duration: 5, videoProviderId: 'seedance', durationSource: 'provider-default' },
    ]);
    const plan = planned.timingPlan!;
    expect(plan.videoSec).toBe(15);
    expect(plan.targetDurationSec + plan.videoSec! + plan.studentActivitySec! + plan.transitionSec!).toBe(180);
    expect(plan.paragraphBudgets?.reduce((sum, part) => sum + part.targetDurationSec, 0)).toBe(plan.targetDurationSec);
    expect(plan.speed).toBe(1);
  });

  it('fails unavailable video duration planning before narration instead of assigning zero time', () => {
    const videoOutline = outline({ mediaGenerations: [{ type: 'video', elementId: 'v1', prompt: '实验' }] });
    expect(() => prepareVideoTimingRequests(videoOutline)).toThrow('未配置可用的视频供应商');
    expect(() => prepareVideoTimingRequests(videoOutline, 'sora')).toThrow('没有可计算的默认视频时长');
    const diagnostics: string[] = [];
    const [overBudget] = attachTtsTimingPlans([{ ...videoOutline, targetDurationSec: 5 }], selection, 'seedance',
      (message) => { diagnostics.push(message); });
    expect(overBudget.timingPlan).toMatchObject({ videoSec: 5, taskFitsBudget: false });
    expect(diagnostics[0]).toContain('没有讲解或活动余量');
    expect(() => prepareVideoTimingRequests({ ...videoOutline, mediaGenerations: [{ ...videoOutline.mediaGenerations![0], duration: -1 }] }, 'seedance')).toThrow('时长必须为正数');
  });

  it('normalizes unsupported requested duration once and records that the provider default was used', () => {
    const [planned] = attachTtsTimingPlans([outline({ mediaGenerations: [{ type: 'video', elementId: 'v1', prompt: '过程', duration: 10 }] })], selection, 'veo');
    expect(planned.mediaGenerations?.[0]).toMatchObject({ duration: 8, durationSource: 'provider-default' });
    expect(planned.timingPlan?.videoSec).toBe(8);
  });

  it('turns almost the whole slide budget into natural-speed script content', () => {
    const [planned] = attachTtsTimingPlans([outline({})], selection);
    const plan = planned.timingPlan!;

    expect(plan.pageKind).toBe('slide');
    expect(plan.speed).toBe(1);
    expect(plan.naturalSpeedLocked).toBe(true);
    expect(plan.studentActivitySec).toBe(0);
    expect(plan.transitionSec).toBeGreaterThanOrEqual(3);
    expect(plan.transitionSec).toBeLessThanOrEqual(6);
    expect(
      plan.targetDurationSec + (plan.studentActivitySec ?? 0) + (plan.transitionSec ?? 0),
    ).toBe(180);
  });

  it('budgets only the narration roles present in the adopted page design', () => {
    const [planned] = attachTtsTimingPlans([outline({
      teachingBrief: {
        schemaVersion: 1,
        explanation: '解释一个机制',
        examples: [],
        conditions: [],
        evidence: [],
        assessmentFocus: '解释机制',
        teachingPlan: {
          purpose: '解释机制', priorKnowledge: '', newContent: '机制', learnerQuestion: '',
          reasoningSteps: ['条件', '过程', '结果'], takeaway: '机制结论',
          visibleContent: ['条件到结果'], narrationFocus: ['中间过程'],
          entryPoint: { kind: 'continuation', object: '刚建立的条件', bridge: '继续追踪结果怎样发生' },
        },
      },
    })], selection);

    expect(planned.timingPlan?.paragraphBudgets?.map((part) => part.role)).toEqual(['explanation']);
  });

  it('uses widget steps and type for an interactive page breakdown', () => {
    const [planned] = attachTtsTimingPlans([
      outline({
        id: 'code-page',
        type: 'interactive',
        widgetType: 'code',
        widgetOutline: {
          steps: ['read starter code', 'implement', 'run tests'],
        },
        targetDurationSec: 600,
      }),
    ], selection);
    const plan = planned.timingPlan!;

    expect(plan.pageKind).toBe('interactive');
    expect(plan.readingThinkingSec).toBeGreaterThan(0);
    expect(plan.operationSec).toBeGreaterThan(0);
    expect(plan.studentActivitySec).toBe(
      (plan.readingThinkingSec ?? 0) + (plan.operationSec ?? 0),
    );
    expect(plan.taskComplexity).toBe('high');
    expect(
      plan.targetDurationSec + (plan.studentActivitySec ?? 0) + (plan.transitionSec ?? 0),
    ).toBe(600);
  });

  it('uses quiz configuration and keeps feedback inside narration', () => {
    const [planned] = attachTtsTimingPlans([
      outline({
        id: 'quiz-page',
        type: 'quiz',
        quizConfig: {
          questionCount: 3,
          questionTypes: ['single', 'short_answer', 'scenario_task'],
          difficulty: 'hard',
        },
        targetDurationSec: 480,
      }),
    ], selection);
    const plan = planned.timingPlan!;

    expect(plan.pageKind).toBe('quiz');
    expect(plan.readingThinkingSec).toBeGreaterThan(0);
    expect(plan.operationSec).toBeGreaterThan(0);
    expect(plan.feedbackSec).toBeGreaterThan(0);
    expect(plan.feedbackSec).toBeLessThanOrEqual(plan.targetDurationSec);
    expect(
      plan.targetDurationSec + (plan.studentActivitySec ?? 0) + (plan.transitionSec ?? 0),
    ).toBe(480);
  });

  it('uses the exact selected voice calibration in the generated page plan', () => {
    const text = '这是用于课堂逐页讲稿预算的音色校准样本。'.repeat(12);
    registerTtsVoiceTimingCalibration(createTtsVoiceTimingCalibration({
      providerId: 'generation-voice-test',
      modelId: 'natural-model',
      voiceId: 'teacher-voice',
      text,
      measuredDurationSec: 30,
    }));

    const [planned] = attachTtsTimingPlans([outline({ targetDurationSec: 120 })], {
      providerId: 'generation-voice-test',
      modelId: 'natural-model',
      voiceId: 'teacher-voice',
      speed: 2,
      language: 'zh-CN',
    });

    expect(planned.timingPlan).toMatchObject({
      providerId: 'generation-voice-test',
      modelId: 'natural-model',
      voiceId: 'teacher-voice',
      calibrationSource: 'configured',
      naturalSpeedLocked: true,
      speed: 1,
    });
    expect(planned.timingPlan?.targetUnits).toBeGreaterThan(0);
  });

  it('preserves the teaching blueprint narration share instead of inferring a second split', () => {
    const planned = attachTtsTimingPlans([
      outline({
        id: 'blueprint-1', targetDurationSec: 120,
        plannedTiming: { narrationSec: 80, learnerActivitySec: 35, transitionSec: 5, role: 'teaching' },
      }),
      outline({
        id: 'blueprint-2', targetDurationSec: 180,
        plannedTiming: { narrationSec: 124, learnerActivitySec: 50, transitionSec: 6, role: 'teaching' },
      }),
    ], selection);
    expect(planned.map((page) => ({
      targetDurationSec: page.targetDurationSec,
      narrationSec: page.timingPlan?.targetDurationSec,
      studentActivitySec: page.timingPlan?.studentActivitySec,
      transitionSec: page.timingPlan?.transitionSec,
    }))).toEqual([
      { targetDurationSec: 120, narrationSec: 80, studentActivitySec: 35, transitionSec: 5 },
      { targetDurationSec: 180, narrationSec: 124, studentActivitySec: 50, transitionSec: 6 },
    ]);
    expect(planned.every((page) => page.timingPlan?.naturalSpeedLocked === true)).toBe(true);
    expect(planned[0]?.teachingStageTiming).toMatchObject({ targetDurationSec: 300, narrationTargetDurationSec: 204 });
  });

  it('records a nonconserving timing split while preserving the adopted narration and page budget', () => {
    const diagnostics: string[] = [];
    const [planned] = attachTtsTimingPlans([outline({
      targetDurationSec: 300,
      plannedTiming: { narrationSec: 204, learnerActivitySec: 80, transitionSec: 12, role: 'teaching' },
    })], selection, undefined, (message) => { diagnostics.push(message); });
    expect(planned.targetDurationSec).toBe(300);
    expect(planned.timingPlan).toMatchObject({ narrationSec: 204, studentActivitySec: 80, transitionSec: 12, taskFitsBudget: false });
    expect(diagnostics[0]).toContain('教学蓝图计时不守恒');
    expect(planned.timingPlan?.timingRationale).toContain(diagnostics[0]);
  });

  it('does not add student TTS timing to teacher-only resources', () => {
    const [planned] = attachTtsTimingPlans([
      outline({ audience: 'teacher', ttsPolicy: 'none' }),
    ], selection);

    expect(planned.timingPlan).toBeUndefined();
  });

  it('reports a zero-operation interactive allocation without falsifying task fitness', () => {
    const diagnostics: string[] = [];
    const [planned] = attachTtsTimingPlans([outline({
      type: 'interactive', widgetType: 'simulation', targetDurationSec: 159,
      plannedTiming: { narrationSec: 154, learnerActivitySec: 0, transitionSec: 5, role: 'teaching' },
    })], selection, undefined, message => diagnostics.push(message));
    expect(planned.timingPlan).toMatchObject({ narrationSec: 154, studentActivitySec: 0,
      transitionSec: 5, taskFitsBudget: false });
    expect(diagnostics.some(message => message.includes('互动操作预算不足'))).toBe(true);
  });

  it.each([47, 155])('compares adopted quiz time %s with the same modeled question demand without reallocating it', (studentSec) => {
    const diagnostics: string[] = [];
    const source = outline({ type: 'quiz', targetDurationSec: 45 + studentSec,
      plannedTiming: { narrationSec: 41, learnerActivitySec: studentSec, transitionSec: 4, role: 'assessment' },
      quizConfig: { questionCount: 2, difficulty: 'medium', questionTypes: ['single', 'multiple'] } });
    const [planned] = attachTtsTimingPlans([source], selection, undefined, message => diagnostics.push(message));
    expect(planned.timingPlan).toMatchObject({ narrationSec: 41, studentActivitySec: studentSec,
      transitionSec: 4, recommendedStudentActivitySec: 125, taskFitsBudget: studentSec >= 125 });
    expect(planned.targetDurationSec).toBe(source.targetDurationSec);
    expect(planned.plannedTiming).toEqual(source.plannedTiming);
    expect(diagnostics.some(message => message.includes('测验作答预算不足'))).toBe(studentSec < 125);
  });

  it('preserves the previous generation policy quiz advice and exact authoring timing when explicitly selected', () => {
    const [legacy] = attachTtsTimingPlans([outline({ type: 'quiz', targetDurationSec: 92,
      plannedTiming: { narrationSec: 41, learnerActivitySec: 47, transitionSec: 4, role: 'assessment' },
      quizConfig: { questionCount: 2, difficulty: 'medium', questionTypes: ['single', 'multiple'] } })],
    selection, undefined, undefined, { actualQuizTiming: false });
    expect(legacy.timingPlan).toMatchObject({ recommendedStudentActivitySec: 125,
      studentActivitySec: 47, taskFitsBudget: true });
    expect(legacy.timingPlan?.timingRationale).toEqual([
      'Question count, question type, and difficulty determine reading, thinking, and response demand.',
      'Simplify the generated task to fit the confirmed page budget; never speed up TTS or extend the page.',
      'Guidance and feedback follow question reasoning demand; spare page time is reserved for student reading and checking, never speech padding.',
      'Preserve the approved teaching-blueprint narration, learner-activity, and transition budget.',
    ]);
  });

  it('recomputes the actual three quiz formats while retaining the approved 765 seconds and canonical teaching', () => {
    const canonical = { sectionId: 'section', segmentIds: ['canonical'] };
    const [teaching, quiz] = attachTtsTimingPlans([
      outline({ id: 'teaching', targetDurationSec: 673,
        plannedTiming: { narrationSec: 463, learnerActivitySec: 180, transitionSec: 30, role: 'teaching' },
        teachingBrief: { schemaVersion: 1, explanation: '原始讲解不变', examples: [], conditions: [], evidence: [],
          assessmentFocus: '', manuscript: canonical } }),
      outline({ id: 'check', type: 'quiz', targetDurationSec: 92,
        plannedTiming: { narrationSec: 41, learnerActivitySec: 47, transitionSec: 4, role: 'assessment' },
        quizConfig: { questionCount: 2, difficulty: 'medium', questionTypes: ['single', 'multiple', 'fill_blank'] } }),
    ], selection);
    const original = structuredClone(quiz);
    const questions = [
      { id: 'single', type: 'single' as const, format: 'single_choice' as const, question: '主导任务？' },
      { id: 'multiple', type: 'multiple' as const, format: 'multiple_choice' as const, question: '哪些难点？' },
      { id: 'blank', type: 'short_answer' as const, format: 'fill_blank' as const, question: '难点是____。' },
    ];
    const diagnostics: string[] = [];
    const actual = reconcileGeneratedQuizTiming(quiz, questions, message => diagnostics.push(message));
    expect(actual.timingPlan).toMatchObject({ narrationSec: 41, studentActivitySec: 47,
      transitionSec: 4, recommendedStudentActivitySec: 180, taskFitsBudget: false });
    expect(diagnostics[0]).toContain('实际 3 题需要 180 秒，实际分配 47 秒');
    expect(actual.targetDurationSec! + teaching.targetDurationSec!).toBe(765);
    expect(actual.plannedTiming).toEqual(original.plannedTiming);
    expect(quiz).toEqual(original);
    expect(actual.quizConfig).toEqual(original.quizConfig);
    expect(teaching.teachingBrief?.manuscript).toEqual(canonical);
    expect(teaching.teachingBrief?.explanation).toBe('原始讲解不变');
  });

  it('accepts sufficient actual quiz time and clears only obsolete estimated task fitness', () => {
    const [quiz] = attachTtsTimingPlans([outline({ type: 'quiz', targetDurationSec: 92,
      plannedTiming: { narrationSec: 41, learnerActivitySec: 47, transitionSec: 4, role: 'assessment' },
      quizConfig: { questionCount: 2, difficulty: 'medium', questionTypes: ['single', 'multiple'] } })], selection);
    expect(quiz.timingPlan?.taskFitsBudget).toBe(false);
    const actual = reconcileGeneratedQuizTiming(quiz, [{ id: 'one', type: 'single', question: '判断。' }]);
    expect(actual.timingPlan).toMatchObject({ recommendedStudentActivitySec: 60,
      studentActivitySec: 47, taskFitsBudget: false });
    const sufficient = reconcileGeneratedQuizTiming({ ...quiz, targetDurationSec: 105,
      timingPlan: { ...quiz.timingPlan!, studentActivitySec: 60, activityTargetDurationSec: 105 } },
    [{ id: 'one', type: 'single', question: '判断。' }]);
    expect(sufficient.timingPlan).toMatchObject({ recommendedStudentActivitySec: 60,
      studentActivitySec: 60, taskFitsBudget: true });
  });

  it('upgrades canonical teaching pages to course narration while preserving embedded resources', () => {
    const [canonical, embedded] = normalizeSceneOutlinesForGeneration([
      outline({
        id: 'canonical', generationPurpose: 'knowledge-teaching', audience: 'student',
        lectureSectionId: 'section-1', narrationMode: 'embedded-segment',
      }),
      outline({ id: 'branch-resource', narrationMode: 'embedded-segment' }),
    ]);

    expect(canonical.narrationMode).toBe('standalone-course');
    expect(embedded.narrationMode).toBe('embedded-segment');
  });
});
