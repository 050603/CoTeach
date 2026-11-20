import { describe, expect, it, vi } from 'vitest';

import type { AICallFn, SceneContentFailure } from '@openmaic/generation';
import { generateSceneContent } from '@openmaic/generation';
import { pblOutline, quizOutline, slideOutline, widgetOutline } from './scene-fixtures.js';

describe('scene content model-output failures', () => {
  const uppercaseMarkup = '<!DOCTYPE HTML><HTML><BODY><p>保留原始内容</p>';
  const implicitRoot = '<body><p>保留原始内容</p><script>const codeExample = "</html>";</script>';
  const fencedFragment = '<main><p>保留原始内容</p></main><script>window.lessonLoaded = true;</script>';

  it.each([
    ['uppercase document in surrounding text', 'Generated page:\n<!-- example <html> -->\n' + uppercaseMarkup + '</BODY></HTML>\nEnd of response.', uppercaseMarkup],
    ['implicit closing tags with a closing tag in source code', implicitRoot, implicitRoot],
    ['explicitly labeled HTML fragment', '```html\n' + fencedFragment + '\n```', fencedFragment],
  ])('preserves a valid %s in a single model response', async (_label, response, expectedMarkup) => {
    const aiCall: AICallFn = vi.fn(async () => response);
    const onFailure = vi.fn();

    const content = await generateSceneContent(widgetOutline(), aiCall, { onFailure });

    expect(content).toMatchObject({ html: expect.stringContaining(expectedMarkup) });
    expect(content).not.toMatchObject({ html: expect.stringContaining('End of response.') });
    expect(onFailure).not.toHaveBeenCalled();
    expect(aiCall).toHaveBeenCalledOnce();
  });

  it.each([
    ['slide', slideOutline, JSON.stringify({ background: { type: 'solid', color: '#fff' } })],
    ['quiz', quizOutline, JSON.stringify({ question: 'not an array' })],
    ['interactive', widgetOutline, 'INTERACTIVE_RAW_SENTINEL'],
    ['interactive data', widgetOutline, '```json\n{"text":"<html>example</html>"}\n```'],
  ] as const)(
    'reports invalid-model-output before returning null for malformed %s content',
    async (_type, makeOutline, response) => {
      const aiCall: AICallFn = vi.fn(async () => response);
      const failures: SceneContentFailure[] = [];

      const content = await generateSceneContent(makeOutline(), aiCall, {
        onFailure: (failure) => failures.push(failure),
      });

      expect(content).toBeNull();
      expect(failures).toEqual([{ code: 'invalid-model-output' }]);
      expect(aiCall).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    ['an empty element list', { elements: [] }],
    ['a null element', { elements: [null] }],
    ['an unknown element type', { elements: [{ type: 'mystery' }] }],
  ])('classifies %s as invalid slide output without throwing a raw error', async (_label, payload) => {
    const failures: SceneContentFailure[] = [];

    const content = await generateSceneContent(slideOutline(), async () => JSON.stringify(payload), {
      onFailure: (failure) => failures.push(failure),
    });

    expect(content).toBeNull();
    expect(failures).toEqual([{ code: 'invalid-model-output' }]);
  });

  it('does not classify capability gates, PBL failures, or provider exceptions', async () => {
    const gateFailures: SceneContentFailure[] = [];
    const gateAiCall: AICallFn = vi.fn();
    const proceduralOutline = {
      ...widgetOutline(),
      widgetType: 'procedural-skill' as const,
      widgetOutline: { concept: 'Calibrate a device' },
    };

    await expect(
      generateSceneContent(proceduralOutline, gateAiCall, {
        onFailure: (failure) => gateFailures.push(failure),
      }),
    ).resolves.toBeNull();
    expect(gateFailures).toEqual([]);
    expect(gateAiCall).not.toHaveBeenCalled();

    const pblFailures: SceneContentFailure[] = [];
    await expect(
      generateSceneContent(
        pblOutline(),
        async () => {
          throw new Error('PBL_PROVIDER_SENTINEL');
        },
        { onFailure: (failure) => pblFailures.push(failure) },
      ),
    ).rejects.toMatchObject({ name: 'PBLGenerationError' });
    expect(pblFailures).toEqual([]);

    const providerFailures: SceneContentFailure[] = [];
    await expect(
      generateSceneContent(
        slideOutline(),
        async () => {
          throw new Error('SLIDE_PROVIDER_SENTINEL');
        },
        { onFailure: (failure) => providerFailures.push(failure) },
      ),
    ).rejects.toThrow('SLIDE_PROVIDER_SENTINEL');
    expect(providerFailures).toEqual([]);
  });
});
