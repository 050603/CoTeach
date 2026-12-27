import { describe, expect, it } from 'vitest';
import type { Action } from '@openmaic/lib/types/action';
import type { SceneOutline } from '@openmaic/lib/types/generation';
import {
  addPageTimingPauses,
  addStudentActivityPause,
  normalizeSlideActivityPause,
  normalizeStudentActivityPause,
} from './activity-gate';

describe('addStudentActivityPause', () => {
  it('removes retired thinking controls without deducting their duration from page timing', () => {
    const outline = { id: 'page', type: 'slide', timingPlan: { studentActivitySec: 10 } } as SceneOutline;
    const spoken: Action = { id: 'explain', type: 'speech', text: '解释判断依据。' };
    const controls = [
      { id: 'thinking', type: 'speech', text: '', timelinePauseSec: 3, timelinePausePurpose: 'guided-thinking' },
      { id: 'case', type: 'speech', text: '', timelinePauseSec: 5, timelinePausePurpose: 'case-observation' },
    ] as unknown as Action[];
    expect(addStudentActivityPause(outline, [spoken, ...controls])).toEqual([
      spoken, expect.objectContaining({ timelinePauseSec: 10, timelinePausePurpose: 'learner-reflection' }),
    ]);
  });

  it('retains the full explicit operation allocation after removing retired controls', () => {
    const spoken: Action = { id: 'guide', type: 'speech', text: '比较给定条件，再操作。' };
    const outline = { id: 'page', type: 'interactive', timingPlan: { studentActivitySec: 60 },
      interactionPlan: { version: 'guided-operation-v1', estimatedOperationSec: 60, stages: [] },
    } as unknown as SceneOutline;
    const result = addStudentActivityPause(outline, [spoken,
      { id: 'think', type: 'speech', text: '', timelinePauseSec: 3, timelinePausePurpose: 'guided-thinking' } as unknown as Action]);
    expect(result).toEqual([spoken, expect.objectContaining({ activityPauseSec: 60, activityCompletionPolicy: 'explicit-completion' })]);
    expect(normalizeStudentActivityPause(JSON.parse(JSON.stringify(result)))).toEqual(result);
  });

  it('retains an explicit guided task wait even when the allocated operation duration is zero', () => {
    const outline = { type: 'interactive', timingPlan: { studentActivitySec: 0 },
      interactionPlan: { version: 'guided-operation-v1', initialVisibleTargetIds: ['task'],
        stages: [], estimatedOperationSec: 80 },
    } as unknown as SceneOutline;
    const speech: Action[] = [{ id: 'intro', type: 'speech', text: '现在开始比较。' }];
    expect(addStudentActivityPause(outline, speech)).toEqual([
      ...speech,
      expect.objectContaining({ activityPauseSec: 80, activityCompletionPolicy: 'explicit-completion',
        activityPausePosition: 'after-narration' }),
    ]);
  });
  it('uses the fresh output policy for adaptive widgets without inventing a source phase plan', () => {
    const outline = { type: 'interactive', timingPlan: { studentActivitySec: 45 } } as SceneOutline;
    const actions: Action[] = [{ id: 'intro', type: 'speech', text: '调整参数并观察结果。' }];
    const fresh = addPageTimingPauses(outline, actions, 'learner-paced-v1');
    expect(fresh).toHaveLength(2);
    expect(fresh[1]).toMatchObject({ activityCompletionPolicy: 'explicit-completion', activityPauseSec: 45 });
    expect(addPageTimingPauses(outline, actions).some(action => action.type === 'speech'
      && action.activityCompletionPolicy === 'explicit-completion')).toBe(false);
    expect(outline).not.toHaveProperty('interactionPlan');
  });
  it('waits for the learner before automatic widget demonstrations', () => {
    const outline = {
      type: 'interactive',
      timingPlan: { studentActivitySec: 90 },
    } as SceneOutline;
    const actions = [
      { id: 'intro', type: 'speech', text: '先观察演示' },
      { id: 'demo', type: 'widget_setState', state: { speed: 2 } },
      { id: 'feedback', type: 'speech', text: '总结你的发现' },
    ] as Action[];

    const result = addStudentActivityPause(outline, actions);

    expect(result.map((action) => action.id)).toEqual([
      'intro',
      expect.stringMatching(/^activity_pause_/),
      'demo',
      'feedback',
    ]);
  });

  it('keeps all canonical interactive paragraphs before learner work after persistence normalization', () => {
    const outline = { type: 'interactive', timingPlan: { studentActivitySec: 60, transitionSec: 3 },
      teachingBrief: { manuscript: { sectionId: 'section', segmentIds: ['intro', 'conditions', 'instructions'] } },
    } as SceneOutline;
    const spoken = [
      { id: 'intro', type: 'speech', text: '先观察结果。' },
      { id: 'conditions', type: 'speech', text: '比较时保持其余条件不变。' },
      { id: 'instructions', type: 'speech', text: '现在调整参数并记录变化。' },
    ] as Action[];
    const result = addPageTimingPauses(outline, spoken);
    const restored = normalizeStudentActivityPause(JSON.parse(JSON.stringify(result)));
    expect(restored.map((action) => action.id)).toEqual([
      'intro', 'conditions', 'instructions', expect.stringMatching(/^activity_pause_/), expect.stringMatching(/^page_transition_/),
    ]);
    expect(restored.filter((action) => action.type === 'speech' && action.text.trim())).toEqual(spoken);
    expect(restored[3]).toMatchObject({ activityPausePurpose: 'interaction', activityPauseSec: 60, activityPausePosition: 'after-narration' });
  });

  it('uses the entire first operation in manuscript order, keeping the next highlight with its explanation', () => {
    const outline = { id: 'page', type: 'interactive', timingPlan: { studentActivitySec: 50, transitionSec: 2 },
      teachingBrief: { interactionPlan: { version: 'guided-operation-v1', stages: [
        { segmentIds: ['guide', 'setup'] }, { segmentIds: ['guide', 'result'] },
      ] } },
    } as unknown as SceneOutline;
    const actions: Action[] = [
      { id: 'setup', type: 'speech', text: '只改变一个条件。' },
      { id: 'guide', type: 'speech', text: '请操作，再观察变化。' },
      { id: 'focus', type: 'widget_highlight', target: '#observation' },
      { id: 'result', type: 'speech', text: '一起解释刚才观察到的现象。' },
    ];
    const timed = addPageTimingPauses(outline, actions, 'learner-paced-v1');
    expect(timed.map(a => a.id)).toEqual(['setup', 'guide', 'page:activity-pause', 'focus', 'result',
      expect.stringMatching(/^page_transition_/)]);
    expect(timed[2]).toMatchObject({ explorationCueId: 'guide', activityCompletionPolicy: 'explicit-completion',
      activityPauseSec: 50 });
    const reloaded = JSON.parse(JSON.stringify(timed)) as Action[];
    expect(normalizeStudentActivityPause(reloaded)).toBe(reloaded);
    const edited = [reloaded[0], reloaded[1], reloaded[3], reloaded[4], reloaded[2], reloaded[5]];
    expect(normalizeStudentActivityPause(edited)).toEqual(timed);
    expect(normalizeStudentActivityPause(edited.filter(a => a.id !== 'guide')).map(a => a.id))
      .toEqual(['setup', 'focus', 'result', 'page:activity-pause', reloaded[5].id]);
  });

  it.each([{ ids: [] }, { ids: ['missing'] }, { ids: ['guide', 'missing'] }])('does not guess a first operation cue from $ids', ({ ids }) => {
    const outline = { id: 'page', type: 'interactive', interactionPlan: { version: 'guided-operation-v1',
      stages: [{ segmentIds: ids }] } } as unknown as SceneOutline;
    const timed = addStudentActivityPause(outline, [
      { id: 'guide', type: 'speech', text: '先观察。' },
      { id: 'next', type: 'speech', text: '接着操作。' },
    ]);
    expect(timed.at(-1)).toMatchObject({ activityPausePosition: 'after-narration' });
  });

  it('adds a closing feedback line when the generated script only has an introduction', () => {
    const outline = {
      type: 'quiz',
      timingPlan: { studentActivitySec: 60 },
    } as SceneOutline;
    const result = addStudentActivityPause(outline, [
      { id: 'intro', type: 'speech', text: '请完成测验' },
    ] as Action[]);

    expect(result).toHaveLength(3);
    expect(result[1]).toMatchObject({
      type: 'speech',
      activityPausePurpose: 'quiz',
      activityPauseSec: 60,
    });
    expect(result[2]).toMatchObject({ type: 'speech', title: '测验反馈与过渡' });
  });

  it('places two waits around three authored quiz phases within one activity budget', () => {
    const outline = {
      type: 'quiz',
      timingPlan: { studentActivitySec: 80, transitionSec: 3 },
    } as SceneOutline;
    const actions = [
      { id: 'intro', type: 'speech', text: '请独立作答。', quizNarrationPhase: 'intro' },
      { id: 'review', type: 'speech', text: '解析显示后再核对。', quizNarrationPhase: 'review-guidance' },
      { id: 'handoff', type: 'speech', text: '接下来学习新的判断方法。', quizNarrationPhase: 'handoff' },
    ] as Action[];

    const result = addPageTimingPauses(outline, actions);

    expect(result.map((action) => action.id)).toEqual([
      'intro', expect.stringMatching(/^quiz_submit_pause_/), 'review',
      expect.stringMatching(/^quiz_review_pause_/), 'handoff',
      expect.stringMatching(/^page_transition_/),
    ]);
    expect(result[1]).toMatchObject({ activityPausePurpose: 'quiz-submit', activityPauseSec: 60 });
    expect(result[3]).toMatchObject({ activityPausePurpose: 'quiz', activityPauseSec: 20 });
    expect(result.filter((action) => action.type === 'speech' && action.text.trim())).toHaveLength(3);
  });

  it('normalizes both modern quiz waits independently without moving either past its phase', () => {
    const actions = [
      { id: 'intro', type: 'speech', text: '开始答题', quizNarrationPhase: 'intro' },
      { id: 'review', type: 'speech', text: '查看解析', quizNarrationPhase: 'review-guidance' },
      { id: 'handoff', type: 'speech', text: '继续学习', quizNarrationPhase: 'handoff' },
      { id: 'review-gate', type: 'speech', text: '', activityPausePurpose: 'quiz', activityPauseSec: 10 },
      { id: 'submit-gate', type: 'speech', text: '', activityPausePurpose: 'quiz-submit', activityPauseSec: 20 },
    ] as Action[];

    const result = normalizeStudentActivityPause(actions);

    expect(result?.map((action) => action.id)).toEqual([
      'intro', 'submit-gate', 'review', 'review-gate', 'handoff',
    ]);
    expect(result?.[1]).toMatchObject({ activityPauseSec: 30 });
    expect(result?.[3]).toMatchObject({ activityPauseSec: 30 });
  });

  it('keeps the two quiz waits after the final audio chunk of each phase', () => {
    const actions = [
      { id: 'intro-1', type: 'speech', text: '先听说明', quizNarrationPhase: 'intro' },
      { id: 'intro-2', type: 'speech', text: '再开始作答', quizNarrationPhase: 'intro' },
      { id: 'review-1', type: 'speech', text: '对照解析', quizNarrationPhase: 'review-guidance' },
      { id: 'review-2', type: 'speech', text: '读完再确认', quizNarrationPhase: 'review-guidance' },
      { id: 'handoff', type: 'speech', text: '进入下一节', quizNarrationPhase: 'handoff' },
      { id: 'submit-gate', type: 'speech', text: '', activityPausePurpose: 'quiz-submit', activityPauseSec: 60 },
      { id: 'review-gate', type: 'speech', text: '', activityPausePurpose: 'quiz', activityPauseSec: 20 },
    ] as Action[];

    expect(normalizeStudentActivityPause(actions).map((action) => action.id)).toEqual([
      'intro-1', 'intro-2', 'submit-gate', 'review-1', 'review-2', 'review-gate', 'handoff',
    ]);
  });

  it('migrates an existing late gate ahead of state-changing widget actions', () => {
    const legacyActions = [
      { id: 'intro', type: 'speech', text: '先观察' },
      { id: 'gate', type: 'speech', text: '', activityPauseSec: 90, activityPausePurpose: 'interaction' },
      { id: 'demo', type: 'widget_setState', state: { speed: 2 } },
      { id: 'feedback', type: 'speech', text: '现在请你操作' },
    ] as Action[];

    expect(normalizeStudentActivityPause(legacyActions).map((action) => action.id)).toEqual([
      'intro', 'gate', 'demo', 'feedback',
    ]);
  });

  it('keeps a control highlight before the activity gate and clamps unsafe waits', () => {
    const legacyActions = [
      { id: 'intro', type: 'speech', text: '请拖动滑块并观察结果' },
      { id: 'focus', type: 'widget_highlight', target: '#speed-slider' },
      { id: 'demo', type: 'widget_reveal', target: '#answer' },
      { id: 'gate', type: 'speech', text: '', activityPauseSec: 5, activityPausePurpose: 'interaction' },
      { id: 'feedback', type: 'speech', text: '比较你的结果' },
    ] as Action[];

    const result = normalizeStudentActivityPause(legacyActions);

    expect(result.map((action) => action.id)).toEqual([
      'intro', 'focus', 'gate', 'demo', 'feedback',
    ]);
    expect(result[2]).toMatchObject({ activityPauseSec: 30 });
  });

  it('preserves a modeled student task longer than the legacy global cap', () => {
    const outline = {
      type: 'interactive',
      timingPlan: { studentActivitySec: 2400 },
    } as SceneOutline;

    const result = addStudentActivityPause(outline, [
      { id: 'intro', type: 'speech', text: 'Complete the multi-step task.' },
      { id: 'feedback', type: 'speech', text: 'Review the result.' },
    ] as Action[]);

    expect(result[1]).toMatchObject({
      activityPauseSec: 2400,
      activityPausePurpose: 'interaction',
      activityPauseSource: 'page-timing',
    });
  });

  it('preserves an explicitly planned short learner task instead of padding the page', () => {
    const outline = {
      type: 'interactive',
      timingPlan: { studentActivitySec: 12 },
    } as SceneOutline;

    const result = addStudentActivityPause(outline, [
      { id: 'intro', type: 'speech', text: 'Make one selection.' },
      { id: 'feedback', type: 'speech', text: 'Check the result.' },
    ] as Action[]);

    expect(result[1]).toMatchObject({
      activityPauseSec: 12,
      activityPauseSource: 'page-timing',
    });
  });

  it('keeps slide reading time passive and after all narration', () => {
    const outline = {
      type: 'slide',
      timingPlan: { studentActivitySec: 19, transitionSec: 5 },
    } as SceneOutline;

    const result = addPageTimingPauses(outline, [
      { id: 'intro', type: 'speech', text: '先介绍问题。' },
      { id: 'focus', type: 'spotlight', elementId: 'answer' },
      { id: 'explanation', type: 'speech', text: '再完整解释。' },
    ] as Action[]);

    expect(result.map((action) => action.id)).toEqual([
      'intro',
      'focus',
      'explanation',
      expect.stringMatching(/^learner_reflection_/),
      expect.stringMatching(/^page_transition_/),
    ]);
    expect(result[3]).toMatchObject({
      type: 'speech',
      text: '',
      timelinePauseSec: 19,
      timelinePausePurpose: 'learner-reflection',
    });
    expect(result.some((action) => 'activityPauseSec' in action)).toBe(false);
  });

  it('places passive thinking time after the prompt on a variant slide', () => {
    const outline = {
      type: 'slide',
      teachingBrief: {
        pageTask: { caseUse: 'variant' },
      },
      timingPlan: { studentActivitySec: 12, transitionSec: 3 },
    } as SceneOutline;

    const result = addPageTimingPauses(outline, [
      { id: 'prompt', type: 'speech', text: '只改这一项，请先判断主要改变了什么。' },
      { id: 'explanation', type: 'speech', text: '现在说明判断理由。' },
    ] as Action[]);

    expect(result.map((action) => action.id)).toEqual([
      'prompt',
      expect.stringMatching(/^learner_reflection_/),
      'explanation',
      expect.stringMatching(/^page_transition_/),
    ]);
    expect(result[1]).toMatchObject({
      timelinePauseSec: 12,
      timelinePausePurpose: 'learner-reflection',
    });
  });

  it('migrates a persisted slide activity gate behind narration without showing an operation', () => {
    const result = normalizeSlideActivityPause([
      { id: 'intro', type: 'speech', text: '先介绍问题。' },
      {
        id: 'legacy-gate',
        type: 'speech',
        text: '',
        activityPauseSec: 19,
        activityPausePurpose: 'interaction',
        activityPauseSource: 'page-timing',
      },
      { id: 'focus', type: 'spotlight', elementId: 'answer' },
      { id: 'explanation', type: 'speech', text: '再完整解释。' },
      {
        id: 'transition',
        type: 'speech',
        text: '',
        timelinePauseSec: 5,
        timelinePausePurpose: 'page-transition',
      },
    ] as Action[]);

    expect(result.map((action) => action.id)).toEqual([
      'intro',
      'focus',
      'explanation',
      'legacy-gate',
      'transition',
    ]);
    expect(result[3]).toMatchObject({
      timelinePauseSec: 19,
      timelinePausePurpose: 'learner-reflection',
    });
    expect(result[3]).not.toHaveProperty('activityPauseSec');
    expect(result[3]).not.toHaveProperty('activityPausePurpose');
  });

  it('adds a fixed page-transition pause after all generated actions', () => {
    const outline = {
      type: 'slide',
      timingPlan: { studentActivitySec: 0, transitionSec: 4 },
    } as SceneOutline;

    const result = addPageTimingPauses(outline, [
      { id: 'speech', type: 'speech', text: 'Page explanation.' },
      { id: 'focus', type: 'laser', elementId: 'summary' },
    ] as Action[]);

    expect(result.at(-1)).toMatchObject({
      type: 'speech',
      text: '',
      timelinePauseSec: 4,
      timelinePausePurpose: 'page-transition',
    });
  });
});
