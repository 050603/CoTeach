import { describe, expect, it, vi } from 'vitest';

import type { AICallFn, SceneContentFailure } from '@openmaic/generation';
import { generateSceneActions, generateSceneContent } from '@openmaic/generation';
import { pblOutline, quizOutline, slideOutline, widgetOutline } from './scene-fixtures.js';

describe('scene content model-output failures', () => {
  const shape = { type: 'shape', id: 'evidence', left: 42, top: 50, width: 200, height: 60,
    viewBox: [200, 60], path: 'M0 0H200V60H0Z', fill: '#113355', rotate: -4,
    text: { content: '<p><b>教材原文</b>与适用条件</p>', align: 'bottom', defaultColor: '#eeeeee' } };

  it.each([
    { viewBox: '0 0 200 60' }, { viewBox: [0, 60] }, { path: 1 }, { path: 'M0 0Z10' },
    { path: 'M0 0L4e999 0' }, { path: 'M0 0L6' }, { path: 'M0 0a5 5 0 2 0 1 1' },
    { path: 'M0 0' + 'h1'.repeat(10_000) }, { path: 'M0 0' + ' '.repeat(100_000) },
  ])('preserves the editable label with a diagnostic for malformed generated geometry %#', async patch => {
    const aiCall = vi.fn(async () => JSON.stringify({ elements: [{ ...shape, ...patch }] }));
    const content = await generateSceneContent(slideOutline(), aiCall, { preserveNativeComposition: true });
    expect(content).toMatchObject({ elements: [{ type: 'text', id: shape.id, content: shape.text.content,
      left: shape.left, top: shape.top, width: shape.width, height: shape.height, rotate: -4,
      vAlign: 'bottom', defaultColor: '#eeeeee', fill: shape.fill }],
      qualityDiagnostics: [expect.stringContaining('Shape evidence:')] });
    expect(aiCall).toHaveBeenCalledOnce();
  });

  it.each(['M0 0H200V60H0Z', 'M00 00 200 0 200 60Z M20 30h-10v.5z',
    'm.5 -.5a20 30 0 0110 5z', 'M0 0L4.74e-16 1E+1', 'M1,2C1 2 3 4 5 6S10 12 14 16Q5 6 7 8T9 10Z'])(
    'keeps a valid authored path byte-for-byte (%s)', async path => {
      const content = await generateSceneContent(slideOutline(), async () => JSON.stringify({ elements: [{ ...shape, path }] }),
        { preserveNativeComposition: true });
      expect(content).toMatchObject({ elements: [{ type: 'shape', id: shape.id, path, text: shape.text }] });
      expect(content).not.toHaveProperty('qualityDiagnostics');
    });
  it('derives missing shape geometry from the real box and keeps null optional overlays absent', async () => {
    const content = await generateSceneContent(slideOutline(), async () => JSON.stringify({ elements: [
      { ...shape, path: null, viewBox: null, text: null },
    ] }), { preserveNativeComposition: true });
    expect(content).toMatchObject({ elements: [{ type: 'shape', viewBox: [200, 60], path: 'M0 0 L200 0 L200 60 L0 60 Z' }] });
  });

  it('never invents teaching text for an invalid path without a usable label', async () => {
    const onFailure = vi.fn();
    const content = await generateSceneContent(slideOutline(), async () => JSON.stringify({ elements: [
      { ...shape, path: 'bad', text: { content: '<p>&nbsp;</p>' } },
    ] }), { onFailure, preserveNativeComposition: true });
    expect(content).toBeNull();
    expect(onFailure).toHaveBeenCalledWith(expect.objectContaining({ code: 'invalid-model-output' }));
  });

  it('ignores unknown action names while protecting valid action identity, order and narration', async () => {
    const logger = { warn: vi.fn(), error: vi.fn(), debug: vi.fn(), info: vi.fn() };
    const aiCall = vi.fn(async () => JSON.stringify([
      { type: 'text', content: '第一段' }, { type: 'action', name: 'invented', params: { type: 'speech', text: '伪造' } },
      { type: 'action', tool_name: 'spotlight', tool_id: 'cue-a', parameters: { type: 'invented', id: 'override', elementId: 'heading' } },
      { type: 'text', content: { text: 'not a string' } }, { type: 'text', content: '第二段' },
    ]));
    const actions = await generateSceneActions(slideOutline(), { elements: [] }, aiCall, { requireStructuredOutput: true, logger });
    expect(actions).toMatchObject([{ type: 'speech', text: '第一段' }, { id: 'cue-a', type: 'spotlight', elementId: 'heading' },
      { type: 'speech', text: '第二段' }]);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('invented'));
    expect(aiCall).toHaveBeenCalledOnce();
  });
  it.each([{ type: 'action', name: 'invented' }, { type: 'text', content: 12 },
    { type: 'action', name: 'speech', params: { text: '  ' } }, { type: 'action', name: 'spotlight', params: { elementId: 'heading' } }])(
    'refuses an empty formal narration without another model call or a canned summary (%j)', async item => {
      const aiCall = vi.fn(async () => JSON.stringify([item]));
      await expect(generateSceneActions(slideOutline(), { elements: [] }, aiCall, { requireStructuredOutput: true }))
        .rejects.toMatchObject({ code: 'INVALID_ACTION_OUTPUT' });
      expect(aiCall).toHaveBeenCalledOnce();
    });

  const malformedTable = JSON.stringify({ elements: [
    { type: 'text', content: '<p>学生观察下表</p>', width: 450, height: 60 },
    { type: 'table', id: 'evidence', colWidths: [1], data: [[{ text: '依据' }], 'broken row'] },
  ] });

  it('does not publish a teaching page after losing its comparison table or reauthor the draft', async () => {
    const aiCall = vi.fn(async () => malformedTable);
    const onFailure = vi.fn();
    const content = await generateSceneContent(slideOutline(), aiCall, { onFailure, preserveNativeComposition: true });
    expect(content).toBeNull();
    expect(onFailure).toHaveBeenCalledExactlyOnceWith({ code: 'invalid-model-output', detail: expect.stringContaining('data[1]') });
    expect(aiCall).toHaveBeenCalledOnce();
  });

  it('retains other elements and a durable diagnostic for malformed tables on generic slides', async () => {
    const content = await generateSceneContent(slideOutline(), async () => malformedTable);
    expect(content).toMatchObject({ elements: [{ type: 'text', content: '<p>学生观察下表</p>' }],
      qualityDiagnostics: [expect.stringContaining('data[1]')] });
  });

  it('keeps rich text and gives empty merged-cell placeholders usable measurement defaults', async () => {
    const merged = { id: 'head', text: '<b>比较依据</b>', colspan: 2, rowspan: 1 };
    const content = await generateSceneContent(slideOutline(), async () => JSON.stringify({ elements: [
      { type: 'table', id: 'valid', colWidths: [0.4, 0.6], width: 450, height: 80,
        data: [[merged, { id: 'blank', text: null }]] },
    ] }), { preserveNativeComposition: true });
    expect(content).toMatchObject({ elements: [{ type: 'table', data: [[merged,
      { id: 'blank', text: '', colspan: 1, rowspan: 1 }]] }] });
  });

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
