import { describe, expect, it, vi } from 'vitest';
import { INTERACTIVE_GENERATION_POLICY_V3 } from '@openmaic/generation';
import type { SceneOutline } from '../../types/generation';
import { makeEditInteractiveHtmlTool } from './edit-interactive-html';

const outline: SceneOutline = { id: 'outline', type: 'interactive', title: '显微镜', order: 1,
  description: '调节镜头', keyPoints: ['视野变化'], widgetType: 'simulation',
  interactiveGenerationPolicy: INTERACTIVE_GENERATION_POLICY_V3 };
const html = '<html><body><input id="lens" type="range"><button type="button" data-activity-reset>重置</button>'
  + '<button type="button" data-activity-complete>完成探索</button></body></html>';

function edit(oldText: string, newText: string, managed = true) {
  const tool = makeEditInteractiveHtmlTool({ aiCall: vi.fn(), getSceneContext: () => ({
    stageId: 'stage', outline, allOutlines: [outline],
    content: { type: 'interactive', url: '', html, initialVisibleTargetIds: ['lens'], executionPolicy: 'learner-paced-v1',
      activityLifecycle: managed ? 'player-managed-v1' : undefined },
  }) });
  return tool.execute('edit', { sceneId: 'scene', edits: [{ oldText, newText }] });
}

describe('local editing of a player-managed exploration', () => {
  it('allows label edits under the saved player lifecycle without inventing scripted signals', async () => {
    expect((await edit('完成探索', '继续课程')).details).toEqual({
      sceneId: 'scene', html: html.replace('完成探索', '继续课程'), editCount: 1,
    });
    expect((await edit('完成探索', '继续课程', false)).details.html).toBeNull();
  });

  it('preserves required targets and both navigation buttons even when only the content retained the ids', async () => {
    for (const attribute of ['id="lens"', 'data-activity-reset', 'data-activity-complete']) {
      expect((await edit(attribute, '')).details.html).toBeNull();
    }
  });
});
