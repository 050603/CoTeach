import { describe, expect, it } from 'vitest';
import type { GeneratedSlideContent, SceneOutline } from '@openmaic/lib/types/generation';
import { buildCompleteScene } from './scene-builder';

describe('native slide scene assembly', () => {
  it('preserves every relationship frame and binds only exact original narration phrases', () => {
    const outline: SceneOutline = { id: 'relationship', type: 'slide', title: '因果关系', description: '变异与积累', keyPoints: [], order: 0 };
    const content: GeneratedSlideContent = {
      elements: ['variation', 'accumulation'].map((id) => ({ id, type: 'text', left: 50, top: 140,
        width: 850, height: 100, rotate: 0, content: id, defaultFontName: 'Arial', defaultColor: '#334155' })),
      relationshipPresentation: { version: 'relationship-presentation-v1', layoutVersion: 'measured-relations-v1', regions: [{
        id: 'relation', sourceFingerprint: 'original-source', mode: 'phased',
        nodes: [{ id: 'a', label: '可遗传变异' }, { id: 'b', label: '逐代积累' }], edges: [],
        elementIds: ['variation', 'accumulation'], nodeElementIds: { a: ['variation'], b: ['accumulation'] }, edgeElementIds: {},
        frames: [{ id: 'one', label: '可遗传变异', elementIds: ['variation'] }, { id: 'two', label: '逐代积累', elementIds: ['accumulation'] }],
      }] },
    };
    const before = structuredClone(content);
    const actions = [{ id: 'original-speech', type: 'speech' as const, text: '先看可遗传变异。然后看逐代积累。' }];
    const scene = buildCompleteScene(outline, content, actions, 'stage');
    if (!scene || scene.content.type !== 'slide') throw new Error('Expected native slide scene');
    const canvas = JSON.parse(JSON.stringify(scene.content.canvas));
    expect(canvas.relationshipPresentation.regions[0].frames).toEqual([
      expect.objectContaining({ id: 'one', elementIds: ['variation'], speechBinding: { speechId: 'original-speech', speechAnchor: { quote: '可遗传变异' } } }),
      expect.objectContaining({ id: 'two', elementIds: ['accumulation'], speechBinding: { speechId: 'original-speech', speechAnchor: { quote: '逐代积累' } } }),
    ]);
    expect(scene.actions).toEqual(actions);
    expect(content).toEqual(before);
  });

  it('persists actual display items and compiled target bindings through scene serialization', () => {
    const outline: SceneOutline = { id: 'page', type: 'slide', title: '证据关系', description: '比较说法与记录',
      keyPoints: ['记录必须相关'], order: 0, generationPurpose: 'knowledge-teaching', audience: 'student' };
    const content: GeneratedSlideContent = { elements: [{ id: 'body', type: 'text', left: 50, top: 140,
      width: 850, height: 100, rotate: 0, content: '<p>记录必须与具体说法相关。</p>',
      defaultFontName: 'Noto Sans SC', defaultColor: '#334155' }],
      displayItems: [{ id: 'display-1', text: '记录必须与具体说法相关。', sourceContentIds: ['adopted-content-1'] }],
      contentBindings: [{ sourceContentId: 'display-1', elementId: 'body' },
        { sourceContentId: 'adopted-content-1', elementId: 'body' },
        { sourceContentId: 'page:visible-1', elementId: 'body', selector: { quote: '记录' } }],
    };
    const saved = structuredClone(content);
    const scene = buildCompleteScene(outline, content, [{ id: 'speech', type: 'speech', text: '已经确认的讲稿。' }], 'stage');
    expect(scene?.type).toBe('slide');
    if (!scene || scene.content.type !== 'slide') throw new Error('Expected native slide scene');
    const persisted = JSON.parse(JSON.stringify(scene.content.canvas));
    expect(persisted.displayItems).toEqual(content.displayItems);
    expect(persisted.contentBindings).toEqual(content.contentBindings);
    expect(persisted.theme.fontName).toBe('Noto Sans SC');
    expect(scene.actions).toEqual([{ id: 'speech', type: 'speech', text: '已经确认的讲稿。' }]);
    expect(content).toEqual(saved);
  });
});
