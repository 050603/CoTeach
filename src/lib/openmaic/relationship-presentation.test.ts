import { describe, expect, it } from 'vitest';
import type { RelationshipPresentation, Slide } from '@openmaic/dsl';
import type { Scene } from './types/stage';
import type { SpeechAction } from './types/action';
import { createDefaultSlideContent } from './api/stage-api-defaults';
import { applySlideEditOperation, createSlideEditHistory, redoSlideEditOperation, undoSlideEditOperation } from './edit/slide-ops';
import { commitSlideEdit } from './edit/scene-edit-bridge';
import { duplicateSlideScene } from './edit/slide-defaults';
import { getRelationshipFrameCount, projectRelationshipSlide, planRelationshipPresentation, relationshipFrameAt,
  relationshipPresentationDiagnostics, bindRelationshipPresentationToSpeech } from './relationship-presentation';

function fixture() {
  const content = createDefaultSlideContent();
  content.canvas.elements = ['title', 'a', 'b', 'c', 'ab', 'bc'].map((id) => ({ id, type: 'text' as const,
    left: 30, top: 80, width: 200, height: 60, rotate: 0, content: `<p>${id}</p>`, defaultFontName: 'Arial', defaultColor: '#111111' }));
  const speech: SpeechAction = { id: 'speech', type: 'speech', text: '起点。变化。结果。', audioUrl: '/test.wav', audioDurationSec: 9,
    speechAlignment: { status: 'aligned', version: 'test', textHash: '', audioHash: '', spans: Array.from('起点。变化。结果。', (text, i) => ({ text,
      startChar: i, endChar: i + 1, startMs: i * 1000, endMs: (i + 1) * 1000 })) } };
  content.canvas.relationshipPresentation = { version: 'relationship-presentation-v1', layoutVersion: 'measured-relations-v1', regions: [{
    id: 'relation', sourceFingerprint: 'saved-source', mode: 'phased',
    nodes: [{ id: 'a', label: '起点' }, { id: 'b', label: '变化' }, { id: 'c', label: '结果' }],
    edges: [{ id: 'ab', from: 'a', to: 'b', label: '先' }, { id: 'bc', from: 'b', to: 'c', label: '后' }],
    elementIds: ['a', 'b', 'c', 'ab', 'bc'], nodeElementIds: { a: ['a'], b: ['b'], c: ['c'] }, edgeElementIds: { ab: ['ab'], bc: ['bc'] },
    frames: ['起点', '变化', '结果'].map((label, index) => ({ id: `frame-${index}`, label,
      elementIds: [['a'], ['a', 'ab', 'b'], ['b', 'bc', 'c']][index], speechBinding: { speechId: speech.id, speechAnchor: { quote: label } } })),
  }] };
  const scene: Scene = { id: 'page', stageId: 'stage', type: 'slide', order: 0, title: '关系', content, actions: [speech] };
  return { content, slide: content.canvas, speech, scene };
}

describe('relationship frame projection', () => {
  it.each(['measured-relations-v2', 'measured-relations-v3', 'measured-relations-v4', 'measured-relations-v5', 'measured-relations-v6', 'measured-relations-v7', 'measured-relations-v8'] as const)('projects %s while continuing to read earlier saved presentations', (version) => {
    const { slide } = fixture();
    const graphical = structuredClone(slide);
    graphical.relationshipPresentation!.layoutVersion = version;
    expect(relationshipPresentationDiagnostics(graphical)).toEqual([]);
    expect(getRelationshipFrameCount(graphical)).toBe(3);
    expect(projectRelationshipSlide(graphical, 2).elements.map((element) => element.id))
      .toEqual(projectRelationshipSlide(slide, 2).elements.map((element) => element.id));
  });

  it('keeps unrelated content, preserves exact metadata and never mutates the saved native union', () => {
    const { slide } = fixture(); const saved = JSON.stringify(slide);
    expect(getRelationshipFrameCount(slide)).toBe(3);
    const projected = projectRelationshipSlide(slide, 1);
    expect(projected.elements.map((element) => element.id)).toEqual(['title', 'a', 'b', 'ab']);
    expect(projected.relationshipPresentation).toBe(slide.relationshipPresentation);
    expect(JSON.stringify(slide)).toBe(saved);
    expect(projectRelationshipSlide(slide, Infinity).elements.map((element) => element.id)).toEqual(['title', 'a']);
    expect(projectRelationshipSlide(slide, 999).elements.map((element) => element.id)).toEqual(['title', 'b', 'c', 'bc']);
  });

  it('supports generated payloads without a theme or slide identity and independent region lengths', () => {
    const { slide } = fixture(); const original = slide.relationshipPresentation!.regions[0];
    const second = { ...original, id: 'second', elementIds: ['other'], nodes: [{ id: 'other', label: '独立' }], edges: [],
      nodeElementIds: { other: ['other'] }, edgeElementIds: {}, frames: [{ id: 'other-one', elementIds: ['other'] }] };
    const payload = { elements: [...slide.elements, { ...slide.elements[1], id: 'other' }], relationshipPresentation: {
      ...slide.relationshipPresentation!, regions: [original, second],
    } };
    expect(projectRelationshipSlide(payload, 2).elements.map((element) => element.id)).toEqual(['title', 'b', 'c', 'bc', 'other']);
  });

  it('fails open for damaged or overlapping ownership while retaining a diagnostic', () => {
    const { slide } = fixture();
    slide.relationshipPresentation!.regions[0].frames[1].elementIds.push('unowned');
    expect(projectRelationshipSlide(slide, 1)).toBe(slide);
    expect(relationshipPresentationDiagnostics(slide).join()).toContain('引用已失效');
    slide.relationshipPresentation = { version: 'relationship-presentation-v1', layoutVersion: 'measured-relations-v1', regions: [null] } as unknown as RelationshipPresentation;
    expect(() => projectRelationshipSlide(slide, 1)).not.toThrow();
    expect(projectRelationshipSlide(slide, 1)).toBe(slide);
  });

  it('leaves old pages untouched', () => {
    const slide = createDefaultSlideContent().canvas;
    expect(projectRelationshipSlide(slide, 1)).toBe(slide);
    expect(getRelationshipFrameCount(slide)).toBe(1);
  });
});

describe('exact relationship speech anchors', () => {
  it('binds unique complete source labels to the unchanged saved narration and never guesses repeated or missing labels', () => {
    const { slide, speech } = fixture();
    slide.relationshipPresentation!.regions[0].frames.forEach((frame) => { delete frame.speechBinding; });
    const bound = bindRelationshipPresentationToSpeech(slide, [speech]);
    expect(bound.diagnostics).toEqual([]);
    expect(bound.slide.relationshipPresentation!.regions[0].frames.map((frame) => frame.speechBinding?.speechAnchor.quote)).toEqual(['起点', '变化', '结果']);
    expect(slide.relationshipPresentation!.regions[0].frames.every((frame) => !frame.speechBinding)).toBe(true);
    const repeated = bindRelationshipPresentationToSpeech(slide, [{ ...speech, text: '起点。变化。变化。结果。' }]);
    expect(repeated.slide.relationshipPresentation!.regions[0].frames[1].speechBinding).toBeUndefined();
    expect(repeated.diagnostics.join()).toContain('手动查看');
  });

  it('evaluates media/character clocks directly and supports backward seek', () => {
    const { scene } = fixture(); const plan = planRelationshipPresentation(scene);
    expect(relationshipFrameAt(plan, { speechId: 'speech', position: 6100, unit: 'media' }).frameIndex).toBe(2);
    expect(relationshipFrameAt(plan, { speechId: 'speech', position: 1000, unit: 'media' }).frameIndex).toBe(0);
    expect(relationshipFrameAt(plan, { speechId: 'speech', position: 3, unit: 'character' }).frameIndex).toBe(1);
  });

  it('keeps all steps manual when even one exact binding is missing', () => {
    const { scene, slide } = fixture(); delete slide.relationshipPresentation!.regions[0].frames[1].speechBinding;
    const plan = planRelationshipPresentation(scene);
    expect(relationshipFrameAt(plan, { speechId: 'speech', position: 8500, unit: 'media' }).frameIndex).toBe(0);
    expect(plan.diagnostics.join()).toContain('手动查看全部步骤');
    expect(getRelationshipFrameCount(slide)).toBe(3);
  });

  it('does not use coarse or missing media alignment as a timing estimate', () => {
    const { scene, speech } = fixture();
    speech.speechAlignment!.spans = [{ text: speech.text, startChar: 0, endChar: speech.text.length, startMs: 0, endMs: 9000 }];
    const coarse = relationshipFrameAt(planRelationshipPresentation(scene), { speechId: 'speech', position: 8000, unit: 'media' });
    expect(coarse.frameIndex).toBe(0); expect(coarse.diagnostics.join()).toContain('精确语音对齐');
    delete speech.speechAlignment;
    expect(relationshipFrameAt(planRelationshipPresentation(scene), { speechId: 'speech', position: 7, unit: 'character' }).frameIndex).toBe(2);
  });
});

describe('native editing and history', () => {
  it('remaps every frame, content reference and speech binding when the course page is duplicated', () => {
    const { scene } = fixture();
    const copy = duplicateSlideScene(scene, '副本', 1);
    if (copy.content.type !== 'slide') throw new Error('slide copy expected');
    const slide = copy.content.canvas;
    expect(relationshipPresentationDiagnostics(slide)).toEqual([]);
    expect(getRelationshipFrameCount(slide)).toBe(3);
    expect(planRelationshipPresentation(copy).points).toHaveLength(3);
    expect(slide.relationshipPresentation!.regions[0].frames[0].speechBinding!.speechId).toBe(copy.actions![0].id);
    expect(projectRelationshipSlide(slide, 0).elements).toHaveLength(2);
    expect(slide.elements.every((element) => scene.content.type === 'slide'
      && !scene.content.canvas.elements.some((old) => old.id === element.id))).toBe(true);
  });

  it('preserves all frames in save/reload, prunes deleted targets without showing overlapping union frames, and restores metadata on undo', () => {
    const { content } = fixture(); const history = createSlideEditHistory(content);
    const next = applySlideEditOperation(history, { type: 'element.delete', elementId: 'ab' });
    expect(getRelationshipFrameCount(next.present.canvas)).toBe(3);
    expect(projectRelationshipSlide(next.present.canvas, 1).elements.map((element) => element.id)).toEqual(['title', 'a', 'b']);
    expect(next.present.canvas.relationshipPresentation!.validation?.status).toBe('needs-review');
    expect(planRelationshipPresentation({ content: next.present, actions: [] }).points).toEqual([]);
    const undo = undoSlideEditOperation(next); expect(undo.present).toEqual(history.present);
    expect(redoSlideEditOperation(undo).present).toEqual(next.present);
    expect(JSON.parse(JSON.stringify(next.present)).canvas.relationshipPresentation).toEqual(next.present.canvas.relationshipPresentation);
  });

  it('keeps presentation membership after a content edit and disables automatic switching until recompiled', () => {
    const { content } = fixture();
    const history = createSlideEditHistory(content);
    const next = structuredClone(content); next.canvas.elements[2] = { ...next.canvas.elements[2], content: '<p>修改后的变化</p>' } as Slide['elements'][number];
    const edited = commitSlideEdit(history, next);
    expect(getRelationshipFrameCount(edited.present.canvas)).toBe(3);
    expect(edited.present.canvas.relationshipPresentation!.validation?.diagnostics.join()).toContain('内容已编辑');
    expect(undoSlideEditOperation(edited).present.canvas.relationshipPresentation).toEqual(content.canvas.relationshipPresentation);
  });
});
