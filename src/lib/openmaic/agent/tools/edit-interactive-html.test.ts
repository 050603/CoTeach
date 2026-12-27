import { expect, it, vi } from 'vitest';
import { OPENMAIC_INTERACTIVE_GENERATION_POLICY } from '@openmaic/generation';
import { makeEditInteractiveHtmlTool } from './edit-interactive-html';
import type { SceneContext } from './regenerate-scene-actions';

it('keeps teacher edits on the native authoring path without asking for a legacy activity protocol', async () => {
  const html = '<html><body><output>4</output><script>const n = 4;</script></body></html>';
  const ctx: SceneContext = {
    stageId: 'stage',
    outline: { id: 'probe', type: 'interactive', order: 1, title: '四个单位', description: '显示长度',
      keyPoints: ['长度'], interactiveGenerationPolicy: OPENMAIC_INTERACTIVE_GENERATION_POLICY },
    allOutlines: [],
    content: { type: 'interactive', url: '', html, activityLifecycle: 'openmaic-native-v1', executionPolicy: 'learner-paced-v1' },
  };
  const aiCall = vi.fn();
  const tool = makeEditInteractiveHtmlTool({ aiCall, getSceneContext: () => ctx });
  const edit = (oldText: string, newText: string) =>
    tool.execute('edit', { sceneId: 'probe', edits: [{ oldText, newText }] });

  const updated = await edit('<output>', '<script src="https://cdn.jsdelivr.net/npm/chart.js"></script><output>');
  expect(updated.details.html).toContain('/vendor/interactive/chart.js@');
  expect(updated.details.html).not.toContain('data-activity-');
  const rejected = await edit('const n = 4;', 'const n = ;');
  expect(rejected).toMatchObject({ isError: true, details: { html: null, editCount: 0 } });
  expect(ctx.content).toMatchObject({ html });
  expect(aiCall).not.toHaveBeenCalled();
});
