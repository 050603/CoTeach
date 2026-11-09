import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { createNativeTeachingTools, getNativeTeachingToolNames } from './native-teaching-tools';

describe('native classroom teaching tools', () => {
  it('retains bounded picture regions for a laser and rejects mixed or out-of-frame selectors', () => {
    const schema = createNativeTeachingTools(['laser']).laser.inputSchema as z.ZodType;
    const selector = { imageRegion: { x: 0.2, y: 0.3, width: 0.15, height: 0.2 } };
    const action = { elementId: 'actual-image', selector, waypoints: [{ elementId: 'actual-image',
      selector: { imageRegion: { x: 0.7, y: 0.3, width: 0.15, height: 0.2 } } }] };
    expect(schema.parse(action)).toEqual(action);
    for (const invalid of [
      { ...selector, quote: 'picture label' }, { ...selector, rowIndex: 1 },
      { imageRegion: { ...selector.imageRegion, x: 0.95 } },
      { imageRegion: { ...selector.imageRegion, width: 0 } },
      { imageRegion: { ...selector.imageRegion, y: Number.NaN } },
      { imageRegion: { ...selector.imageRegion, x: '0.2' } },
    ]) expect(schema.safeParse({ ...action, selector: invalid }).success).toBe(false);
  });
  it('preserves optional code typography through the native tool boundary', () => {
    const schema = createNativeTeachingTools(['wb_draw_code']).wb_draw_code.inputSchema as z.ZodType;
    const code = { language: 'python', code: 'value = 2', x: 40, y: 40 };
    expect(schema.parse(code)).toEqual(code);
    expect(schema.parse({ ...code, fontSize: 24 })).toEqual({ ...code, fontSize: 24 });
    for (const fontSize of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, '24']) {
      expect(schema.safeParse({ ...code, fontSize }).success).toBe(false);
    }
  });
  it('accepts a complete spotlight set and rejects ambiguous partial selectors', () => {
    const schema = createNativeTeachingTools(['spotlight']).spotlight.inputSchema as z.ZodType;
    const frame = { elementId: 'china', targetElementIds: ['china', 'capital-link', 'beijing'] };
    expect(schema.parse(frame)).toEqual(frame);
    expect(schema.parse({ elementId: 'china', selector: { quote: '中国' } })).toEqual({ elementId: 'china', selector: { quote: '中国' } });
    for (const invalid of [
      { targetElementIds: ['china'] }, { targetElementIds: ['china', 'china'] },
      { targetElementIds: ['china', ' '] }, { elementId: 'heading' },
      { selector: { quote: '中国' } }, { selector: { cellId: 'country' } },
    ]) expect(schema.safeParse({ ...frame, ...invalid }).success).toBe(false);
  });

  it('retains group and connector identity and rejects incompatible chart data', () => {
    const tools = createNativeTeachingTools(['wb_draw_shape', 'wb_draw_line', 'wb_draw_chart']);
    const line = { startX: 240, startY: 140, endX: 440, endY: 140, groupId: 'process', startAnchor: { elementId: 'node', side: 'right' } };
    expect((tools.wb_draw_line.inputSchema as z.ZodType).parse(line)).toEqual(line);
    const chart = { chartType: 'scatter', x: 60, y: 80, width: 600, height: 340, data: { labels: ['A', 'B'], legends: ['X', 'Y'], series: [[1, 2], [3, 4]] } };
    const schema = tools.wb_draw_chart.inputSchema as z.ZodType;
    expect(schema.safeParse(chart).success).toBe(true);
    expect(schema.safeParse({ ...chart, chartType: 'pie' }).success).toBe(false);
    expect(schema.safeParse({ ...chart, data: { ...chart.data, series: [[1], [3, 4]] } }).success).toBe(false);
  });
  it('exposes only supported and role-allowed actions', () => {
    expect(
      getNativeTeachingToolNames([
        'wb_draw_line',
        'not_a_tool',
      ]),
    ).toEqual(['wb_draw_line']);
  });

  it('builds AI SDK tools for whiteboard and simulation actions', () => {
    const tools = createNativeTeachingTools([
      'wb_draw_text',
      'widget_setState',
    ]);

    expect(Object.keys(tools)).toEqual([
      'wb_draw_text',
      'widget_setState',
    ]);
  });
});
