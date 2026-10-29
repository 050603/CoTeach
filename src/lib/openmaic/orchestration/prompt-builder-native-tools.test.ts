import { describe, expect, it } from 'vitest';
import type { AgentConfig } from './registry/types';
import { buildNativeToolPrompt, buildStructuredPrompt } from './prompt-builder';

describe('native classroom tool prompt', () => {
  it.each([buildNativeToolPrompt, buildStructuredPrompt])('aligns whole-block and phrase scope in the assembled slide prompt', (build) => {
    const agent: AgentConfig = { id: 'teacher', name: 'Teacher', role: 'teacher', persona: 'Teach clearly.',
      avatar: '', color: '#000000', allowedActions: ['spotlight', 'laser'], priority: 10,
      createdAt: new Date(0), updatedAt: new Date(0), isDefault: false };
    const prompt = build(agent, { stage: null, currentSceneId: 'page', mode: 'autonomous', whiteboardOpen: false,
      scenes: [{ id: 'page', stageId: 'stage', type: 'slide', title: '知识图谱', order: 0,
        content: { type: 'slide', canvas: { id: 'canvas', elements: [], viewportSize: 1000, viewportRatio: 0.5625,
          theme: { themeColors: ['#16766d'], fontColor: '#334155', fontName: 'Noto Sans SC', backgroundColor: '#ffffff' } } } }] });
    for (const required of ['complete statement or content block', 'specific word or phrase is itself the teaching target',
      'targetElementIds', 'all involved nodes and relation elements', 'no selector']) expect(prompt).toContain(required);
    expect(prompt).not.toContain('Frame ONE');
    expect(prompt).not.toContain('frame one text block or table row');
  });

  it('uses ordinary speech plus native tools instead of JSON action emulation', () => {
    const agent: AgentConfig = {
      id: 'teacher',
      name: 'Teacher',
      role: 'teacher',
      persona: 'Teach clearly.',
      avatar: '',
      color: '#000000',
      allowedActions: ['wb_draw_text', 'wb_draw_line', 'widget_annotation'],
      priority: 10,
      createdAt: new Date(0),
      updatedAt: new Date(0),
      isDefault: false,
    };
    const prompt = buildNativeToolPrompt(agent, {
      stage: null,
      scenes: [],
      currentSceneId: null,
      mode: 'autonomous',
      whiteboardOpen: false,
    });

    expect(prompt).toContain('Use native tool calls for classroom actions');
    expect(prompt).toContain('wb_draw_text');
    expect(prompt).toContain('wb_draw_line');
    expect(prompt).not.toContain('You MUST output a JSON array');
  });
});
