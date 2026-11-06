import { describe, expect, it } from 'vitest';
import type { Slide } from '@openmaic/dsl';
import {
  expandRelationshipExportSlides,
  projectRelationshipExportSlide,
} from './relationship-slides';

function slide(): Slide {
  return {
    id: 'relationship', viewportSize: 1000, viewportRatio: 0.5625,
    theme: { fontName: 'Arial', fontColor: '#111', backgroundColor: '#fff', themeColors: [] },
    elements: ['title', 'one', 'edge', 'two'].map((id) => ({ id, type: 'text', left: 10, top: 10,
      width: 400, height: 100, rotate: 0, content: `<p>${id}</p>`, defaultFontName: 'Arial', defaultColor: '#111' })),
    relationshipPresentation: { version: 'relationship-presentation-v1', layoutVersion: 'measured-relations-v1', regions: [{
      id: 'region', sourceFingerprint: 'saved-source', mode: 'phased',
      nodes: [{ id: 'a', label: '前提' }, { id: 'b', label: '结果' }], edges: [{ id: 'a-b', from: 'a', to: 'b', label: '导致' }],
      elementIds: ['one', 'edge', 'two'], nodeElementIds: { a: ['one'], b: ['two'] }, edgeElementIds: { 'a-b': ['edge'] },
      frames: [{ id: 'first', label: '前提', elementIds: ['one'] }, { id: 'second', label: '结论', elementIds: ['edge', 'two'] }],
    }] },
  };
}

describe('relationship static export views', () => {
  it('expands every view with original-page labels and full element coverage without changing the course', () => {
    const source = slide();
    const before = structuredClone(source);
    const entries = expandRelationshipExportSlides([source]);
    expect(entries).toHaveLength(2);
    expect(entries.map((entry) => entry.slide.elements.map((element) => element.id))).toEqual([
      ['title', 'one'], ['title', 'edge', 'two'],
    ]);
    expect(entries.map((entry) => entry.label)).toEqual(['原第 1 页 · 步骤 1/2 · 前提', '原第 1 页 · 步骤 2/2 · 结论']);
    expect(entries.every((entry) => entry.slide.relationshipPresentation === undefined)).toBe(true);
    expect(new Set(entries.flatMap((entry) => entry.slide.elements.map((element) => element.id))))
      .toEqual(new Set(source.elements.map((element) => element.id)));
    expect(source).toEqual(before);
  });

  it('keeps original IDs on the first frame and avoids collisions with existing pages', () => {
    const source = slide();
    const legacy = { ...source, id: 'relationship__relationship-step-2', relationshipPresentation: undefined };
    const entries = expandRelationshipExportSlides([source, legacy]);
    expect(entries.map((entry) => entry.slide.id)).toEqual([
      'relationship', 'relationship__relationship-step-2-2', 'relationship__relationship-step-2',
    ]);
    expect(entries[2].sourceSlideIndex).toBe(1);
    expect(entries[2].label).toBeUndefined();
    expect(entries[2].slide).toBe(legacy);
  });

  it('defaults screenshots to the first frame and rejects invalid page-local indexes', () => {
    expect(projectRelationshipExportSlide(slide()).elements.map((element) => element.id)).toEqual(['title', 'one']);
    for (const index of [-1, 0.5, 2, Infinity, NaN]) {
      expect(() => projectRelationshipExportSlide(slide(), index)).toThrow('当前页面范围');
    }
    const legacy = { ...slide(), relationshipPresentation: undefined };
    expect(projectRelationshipExportSlide(legacy)).toBe(legacy);
    expect(() => projectRelationshipExportSlide(legacy, 1)).toThrow('当前页面范围');
  });
});
