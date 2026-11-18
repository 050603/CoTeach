import { describe, expect, it } from 'vitest';
import type { SceneOutline } from '@openmaic/lib/types/generation';
import { compileManuscriptInteractiveActions } from './manuscript-interactive-actions';
import { addPageTimingPauses } from './activity-gate';

const narration = { pageId: 'activity', segments: [
  { id: 'section:s1', pageId: 'activity', text: '观察比较表中的两个条件。', semanticIds: [] },
  { id: 'section:s2', pageId: 'activity', text: '现在选择场景，再核对依据。', semanticIds: [] },
] };
const outline = {
  id: 'activity', type: 'interactive', title: '比较两类任务', description: '', keyPoints: [], order: 0,
  interactionPlan: { version: 'guided-operation-v1', initialVisibleTargetIds: ['comparison'], estimatedOperationSec: 80,
    stages: [{ id: 'practice', targetIds: ['choices'], segmentIds: ['section:s2'], operation: '选择并解释',
      feedback: '显示实际选择对应的依据', completion: '记录选择并查看反馈' }] },
  timingPlan: { studentActivitySec: 80 },
} as unknown as SceneOutline;
const content = { html: '<!doctype html><html><body><table id="comparison"></table><div id="choices"></div>'
  + '<script>window.__maicActivity.ready(); function finish(){window.__maicActivity.complete();}'
  + 'function reset(){window.__maicActivity.reset();}</script></body></html>' };

describe('saved interactive manuscript binding', () => {
  it('binds a player-managed activity through its declarative controls and preserves target validation', () => {
    const managed = { html: '<!doctype html><html><body><table id="comparison"></table><div id="choices"></div>'
      + '<button type="button" data-activity-reset>重置</button><button type="button" data-activity-complete>完成</button>'
      + '</body></html>', activityLifecycle: 'player-managed-v1' as const };
    const actions = compileManuscriptInteractiveActions({ outline, content: managed, narration });
    expect(actions.filter(action => action.type === 'speech')).toEqual(narration.segments.map(segment => ({
      id: segment.id, type: 'speech', text: segment.text,
    })));
    expect(actions.filter(action => action.type === 'widget_highlight')).toMatchObject([
      { target: '[id="comparison"]' }, { target: '[id="choices"]' },
    ]);
    expect(() => compileManuscriptInteractiveActions({ outline,
      content: { ...managed, html: managed.html.replace('id="choices"', 'id="other"') }, narration,
    })).toThrow('missing teaching target: choices');
    expect(() => compileManuscriptInteractiveActions({ outline,
      content: { ...managed, html: managed.html.replace('data-activity-reset', 'disabled data-activity-reset') }, narration,
    })).toThrow('enabled native button');
  });

  it('preserves exact speech order, points at actual objects, and waits without a second model call', () => {
    const actions = addPageTimingPauses(outline, compileManuscriptInteractiveActions({ outline, content, narration }));
    expect(actions.filter(action => action.type === 'speech' && action.text)).toEqual(narration.segments.map(segment => ({
      id: segment.id, type: 'speech', text: segment.text,
    })));
    expect(actions.map(action => action.type)).toEqual(['widget_highlight', 'speech', 'widget_highlight', 'speech', 'speech']);
    expect(actions[0]).toMatchObject({ target: '[id="comparison"]' });
    expect(actions[2]).toMatchObject({ target: '[id="choices"]' });
    expect(actions.at(-1)).toMatchObject({ activityPauseSec: 80, activityCompletionPolicy: 'explicit-completion',
      activityPausePosition: 'after-narration' });
  });

  it.each([
    { html: content.html.replace('id="choices"', 'id="other"'), detail: 'missing teaching target: choices' },
    { html: content.html.replace('window.__maicActivity.ready();', ''), detail: 'missing activity ready signal' },
  ])('rejects an unexecutable narration binding as a local technical failure', ({ html, detail }) => {
    expect(() => compileManuscriptInteractiveActions({ outline, content: { html }, narration })).toThrow(detail);
  });

  it('keeps a shared paragraph at its first adopted focus instead of touring future controls before speech', () => {
    const shared = { ...outline, interactionPlan: { ...outline.interactionPlan!, stages: [
      { ...outline.interactionPlan!.stages[0], id: 'observe', targetIds: ['comparison', 'choices'], segmentIds: ['section:s1'] },
      { ...outline.interactionPlan!.stages[0], id: 'later', targetIds: ['choices'], segmentIds: ['section:s1'] },
    ] } };
    const actions = compileManuscriptInteractiveActions({ outline: shared, content, narration });
    const speechIndex = actions.findIndex(action => action.id === 'section:s1');
    expect(actions.slice(0, speechIndex)).toEqual([{ id: 'section:s1:target:0', type: 'widget_highlight', target: '[id="comparison"]' }]);
    expect(actions.filter(action => action.type === 'speech')).toEqual(narration.segments.map(segment => ({
      id: segment.id, type: 'speech', text: segment.text,
    })));
  });

  it('does not invent new canonical segments when the saved plan references a different manuscript', () => {
    const changed = { ...outline, interactionPlan: { ...outline.interactionPlan!, stages: [{
      ...outline.interactionPlan!.stages[0], segmentIds: ['other:s1'],
    }] } };
    expect(() => compileManuscriptInteractiveActions({ outline: changed, content, narration })).toThrow('unknown interactive narration');
  });

  it('preserves legacy saved speech when no phase contract was adopted', () => {
    expect(compileManuscriptInteractiveActions({ outline: { ...outline, interactionPlan: undefined },
      content: { html: '<html></html>' }, narration })).toEqual(narration.segments.map(segment => ({
      id: segment.id, type: 'speech', text: segment.text,
    })));
  });
});
