import { describe, expect, it } from 'vitest';
import { normalizeInteractiveWidgetContract } from './interactive-widget-contract';

describe('interactive author/executor contract', () => {
  it.each(['single-choice', 'multiple-choice', 'single-choice-quiz'])(
    'preserves every adopted quiz field while normalizing %s', widgetType => {
      const widgetOutline = { prompt: '库存更新到5后走哪里？', options: [{ id: 'A', text: '结束' }, { id: 'B', text: '补货' }],
        correctOptionId: 'A', feedback: '5<5不成立', sourceIds: ['source-1'], selection: 'single' };
      const original = JSON.stringify(widgetOutline);
      expect(normalizeInteractiveWidgetContract({ widgetType, widgetOutline })).toEqual({
        widgetType: 'game', widgetOutline: { ...widgetOutline, gameType: 'quiz', adoptedWidgetType: widgetType },
      });
      expect(JSON.stringify(widgetOutline)).toBe(original);
    });
  it('retains multiple-choice identity when the adopted source omits selection mode', () => {
    const widgetOutline = { prompt: '选择所有成立的条件', options: ['A', 'B', 'C'], correctOptionIds: ['A', 'C'] };
    expect(normalizeInteractiveWidgetContract({ widgetType: 'multiple-choice', widgetOutline })).toEqual({
      widgetType: 'game', widgetOutline: { ...widgetOutline, gameType: 'quiz', adoptedWidgetType: 'multiple-choice' },
    });
  });
  it.each(['simulation', 'diagram', 'code', 'game', 'visualization3d', 'procedural-skill'])(
    'retains supported %s configuration', widgetType => {
      const widgetOutline = { task: '完整任务' };
      expect(normalizeInteractiveWidgetContract({ widgetType, widgetOutline })).toEqual({ widgetType, widgetOutline });
    });
  it.each([{ widgetType: 'two-scenario-classification', widgetOutline: { scenarios: ['A', 'B'] } },
    { widgetType: 'game', widgetOutline: ['A', 'B'] }, { widgetType: 'game', widgetOutline: {} }])(
    'reports a source failure without guessing missing configuration', input => {
      expect(() => normalizeInteractiveWidgetContract({ ...input, pageId: 'p1' })).toThrow(expect.objectContaining({
        code: 'COURSE_GENERATION_INTERACTIVE_SOURCE_INVALID', artifactId: 'p1', stage: 'content', isRetryable: false,
      }));
    });
});
