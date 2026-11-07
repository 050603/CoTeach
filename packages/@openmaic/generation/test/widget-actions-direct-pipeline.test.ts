import { describe, expect, it } from 'vitest';

import { generateSceneActions, generateSceneContent } from '@openmaic/generation';
import type { AICallFn } from '@openmaic/generation';
import type { GeneratedInteractiveContent, SceneOutline } from '@openmaic/generation';

function baseInteractiveOutline(overrides: Partial<SceneOutline> = {}): SceneOutline {
  return {
    id: 'scene-widget',
    type: 'interactive',
    title: 'Energy Widget',
    description: 'Explore how energy changes with the slider.',
    keyPoints: ['Observe the slider', 'Set a higher energy value', 'Reveal the formula'],
    order: 0,
    widgetType: 'simulation',
    widgetOutline: { concept: 'Energy transfer', keyVariables: ['energy'] },
    ...overrides,
  };
}

describe('widget actions direct pipeline', () => {
  it('passes the full adopted simulation and preserves its displayed-value feedback basis', async () => {
    const calls: Array<{ system: string; user: string }> = [];
    const task = { population: { total: 40, initialDark: 8 }, variables: ['background'],
      steps: ['运行三代', '记录深色比例变化方向'], completion: '记录实际方向并解释原因' };
    await generateSceneContent(baseInteractiveOutline({ widgetOutline: task }), async (system, user) => {
      calls.push({ system, user }); return '<!doctype html><html><body><main>模拟</main></body></html>';
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].user).toContain(JSON.stringify(task, null, 2));
    expect(calls[0].user).toContain('A small observed change is still a change');
    expect(calls[0].user).toContain('only when the adopted task explicitly defines it');
    expect(calls[0].user).not.toContain('sliders for each variable');
    expect(calls[0].user).toContain('Initial, hidden or still offscreen feedback is not viewed');
    expect(calls[0].user).toContain('before marking feedback viewed or completing');
    expect(calls[0].user).not.toMatch(/\{\{\w+\}\}/);
  });
  it('uses the adopted practice branch without adding scoring or a second task', async () => {
    const calls: Array<{ system: string; user: string }> = [];
    const task = { gameType: 'quiz' as const, questions: [{ id: 'q1', prompt: '当前行动会改变下一状态吗？',
      options: ['会', '不会'], correctIndex: 0, feedback: '根据任务的状态延续判断。' }],
    allowRetry: true, showFeedback: true, completionCondition: '作答并查看依据' };
    const aiCall: AICallFn = async (system, user) => {
      calls.push({ system, user });
      return '<!doctype html><html><body><button id="q1">选择</button></body></html>';
    };
    await generateSceneContent(baseInteractiveOutline({ widgetType: 'game', widgetOutline: task }), aiCall);
    expect(calls).toHaveLength(1);
    expect(calls[0].user).toContain('This is the adopted practice');
    expect(calls[0].user).toContain(JSON.stringify(task, null, 2));
    expect(calls[0].user).not.toContain('correctPoints');
    expect(calls[0].user).not.toContain('speedBonus');
    expect(calls[0].user).not.toMatch(/\{\{\w+\}\}/);
    expect(calls[0].system).not.toContain('NOT A QUIZ');
    expect(calls[0].user).toContain('bring it into the viewport with scrollIntoView');
    expect(calls[0].system).toContain('requestAnimationFrame');
    expect(calls[0].system).toContain('Rendering offscreen or hidden feedback');
  });

  it('carries an explicitly adopted score configuration without inventing a speed reward', async () => {
    const calls: string[] = [];
    await generateSceneContent(baseInteractiveOutline({ widgetType: 'game',
      widgetOutline: { gameType: 'puzzle', scoring: { correctPoints: 3 } },
    }), async (_system, user) => { calls.push(user); return '<html><body>游戏</body></html>'; });
    expect(calls[0]).toContain('"correctPoints": 3');
    expect(calls[0]).not.toContain('speedBonus');
  });
  it('generates widget content without a second teacherActions call', async () => {
    const capturedUsers: string[] = [];
    const aiCall: AICallFn = async (_system, user) => {
      capturedUsers.push(user);
      return '<!DOCTYPE html><html><body><div id="energy-slider"></div></body></html>';
    };

    const content = await generateSceneContent(baseInteractiveOutline(), aiCall, {
      languageDirective: 'Teach in English.',
    });

    expect(capturedUsers).toHaveLength(1);
    expect(content).toMatchObject({
      html: expect.stringContaining('energy-slider'),
      widgetType: 'simulation',
    });
    expect(content && 'teacherActions' in content).toBe(false);
  });

  it('uses interactive action generation directly and preserves all four widget action types', async () => {
    const capturedUsers: string[] = [];
    const aiCall: AICallFn = async (_system, user) => {
      capturedUsers.push(user);
      return JSON.stringify([
        {
          type: 'action',
          name: 'widget_highlight',
          params: { target: '#energy-slider', content: 'Watch this control first.' },
        },
        {
          type: 'action',
          name: 'widget_setState',
          params: { state: { energy: 82 }, content: 'Set energy to a high value.' },
        },
        {
          type: 'action',
          name: 'widget_annotation',
          params: { target: '#result-card', content: 'This result reflects the new state.' },
        },
        {
          type: 'action',
          name: 'widget_reveal',
          params: { target: '#hidden-formula', content: 'Reveal the formula behind it.' },
        },
      ]);
    };
    const legacyContent = {
      html: '<!DOCTYPE html><html><body><div id="energy-slider"></div></body></html>',
      widgetType: 'simulation',
      teacherActions: [
        {
          id: 'legacy-highlight',
          type: 'highlight',
          target: '#legacy',
          content: 'Legacy action should be ignored.',
        },
      ],
    } as unknown as GeneratedInteractiveContent;

    const actions = await generateSceneActions(baseInteractiveOutline(), legacyContent, aiCall, {
      languageDirective: 'Teach in English.',
    });

    expect(capturedUsers).toHaveLength(1);
    expect(capturedUsers[0]).toContain('widget_highlight');
    expect(actions.map((action) => action.type)).toEqual([
      'widget_highlight',
      'widget_setState',
      'widget_annotation',
      'widget_reveal',
    ]);
    expect(actions).toEqual([
      expect.objectContaining({
        type: 'widget_highlight',
        target: '#energy-slider',
        content: 'Watch this control first.',
      }),
      expect.objectContaining({
        type: 'widget_setState',
        state: { energy: 82 },
        content: 'Set energy to a high value.',
      }),
      expect.objectContaining({
        type: 'widget_annotation',
        target: '#result-card',
        content: 'This result reflects the new state.',
      }),
      expect.objectContaining({
        type: 'widget_reveal',
        target: '#hidden-formula',
        content: 'Reveal the formula behind it.',
      }),
    ]);
  });

  it('defaults widget_setState.state to {} when the LLM omits it', async () => {
    const aiCall: AICallFn = async () =>
      JSON.stringify([
        {
          type: 'action',
          name: 'widget_setState',
          params: { content: 'Update the widget.' },
        },
      ]);
    const content = {
      html: '<!DOCTYPE html><html><body></body></html>',
      widgetType: 'simulation',
    } as unknown as GeneratedInteractiveContent;

    const actions = await generateSceneActions(baseInteractiveOutline(), content, aiCall, {
      languageDirective: 'Teach in English.',
    });

    expect(actions).toEqual([
      expect.objectContaining({
        type: 'widget_setState',
        state: {},
        content: 'Update the widget.',
      }),
    ]);
  });
});
