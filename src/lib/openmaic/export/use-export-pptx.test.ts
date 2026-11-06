// @vitest-environment node

import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import type { Slide } from '@openmaic/dsl';
import type { Scene } from '@openmaic/lib/types/stage';
import { buildPptxBlob } from './use-export-pptx';

function slide(id: string): Slide {
  return { id, viewportSize: 1000, viewportRatio: 0.5625,
    theme: { fontName: 'Arial', fontColor: '#111', backgroundColor: '#fff', themeColors: [] },
    elements: ['shared', 'first', 'second'].map((text) => ({ id: `${id}-${text}`, type: 'text',
      left: 20, top: 20, width: 400, height: 100, rotate: 0, content: `<p>${id}-${text}</p>`,
      defaultFontName: 'Arial', defaultColor: '#111' })),
  };
}

describe('editable PPTX relationship expansion', () => {
  it.each([0, 12, undefined, NaN, Infinity, -2])('keeps shape text inside its measured native padding: %j', async (padding) => {
    const source = slide('padded');
    source.elements = [{ id: 'padded-node', type: 'shape', left: 40, top: 120, width: 800, height: 180, rotate: 0,
      viewBox: [800, 180], path: 'M 0 0 L 800 0 L 800 180 L 0 180 Z', fixedRatio: false, fill: '#eef4ff',
      text: { content: '<p>完整保留节点中的中文条件与关系。</p>', defaultFontName: 'Noto Sans SC', defaultColor: '#111', align: 'middle', padding },
    }];
    // A non-default canvas scale verifies that padding is converted from
    // authored pixels rather than accidentally written as PowerPoint points.
    const ratioPx2Inch = 200;
    const ratioPx2Pt = ratioPx2Inch / 72;
    const blob = await buildPptxBlob([source], [], 0.5625, 1000, ratioPx2Inch, ratioPx2Pt);
    const zip = await JSZip.loadAsync(await blob.arrayBuffer());
    const xml = await zip.file('ppt/slides/slide1.xml')!.async('string');
    const textOverlay = xml.match(/<p:sp>[\s\S]*?<\/p:sp>/g)?.find((shape) => shape.includes('<a:t>完整保留节点中的中文条件与关系。</a:t>'));
    expect(textOverlay).toBeDefined();
    const pixels = typeof padding === 'number' && Number.isFinite(padding) && padding >= 0 ? padding : 10;
    const inset = Math.round(pixels / ratioPx2Pt * 12700);
    for (const side of ['lIns', 'rIns', 'tIns', 'bIns']) expect(textOverlay).toContain(`${side}="${inset}"`);
    expect(textOverlay).toContain('cx="3657600" cy="822960"');
    expect(pixels * 2).toBeLessThan(180);
  });

  it('preserves all phases, original notes, and hyperlinks to the first frame after expansion', async () => {
    const first = slide('first');
    first.relationshipPresentation = { version: 'relationship-presentation-v1', layoutVersion: 'measured-relations-v1', regions: [{
      id: 'region', sourceFingerprint: 'saved', mode: 'phased',
      nodes: [{ id: 'a', label: '前提' }, { id: 'b', label: '结果' }], edges: [],
      elementIds: ['first-first', 'first-second'], nodeElementIds: { a: ['first-first'], b: ['first-second'] }, edgeElementIds: {},
      frames: [{ id: 'one', elementIds: ['first-first'] }, { id: 'two', elementIds: ['first-second'] }],
    }] };
    const last = slide('last');
    first.elements.push({ id: 'next', type: 'shape', left: 10, top: 150, width: 100, height: 50, rotate: 0,
      viewBox: [100, 50], path: 'M 0 0 L 100 0 L 100 50 L 0 50 Z', fixedRatio: false, fill: '#fff',
      link: { type: 'slide', target: 'last' } });
    last.elements = [{ id: 'return', type: 'shape', left: 10, top: 10, width: 100, height: 50, rotate: 0,
      viewBox: [100, 50], path: 'M 0 0 L 100 0 L 100 50 L 0 50 Z', fixedRatio: false, fill: '#fff',
      link: { type: 'slide', target: 'first' } }];
    const scenes = [first, last].map((canvas, order) => ({
      id: `scene-${canvas.id}`, title: canvas.id, stageId: 'stage', type: 'slide', order,
      content: { type: 'slide', canvas }, actions: [{ id: `speech-${canvas.id}`, type: 'speech', text: `讲稿-${canvas.id}` }],
    })) as Scene[];
    const before = structuredClone(scenes);
    const blob = await buildPptxBlob([first, last], scenes, 0.5625, 1000, 100, 100 / 72);
    const zip = await JSZip.loadAsync(await blob.arrayBuffer());
    const xml1 = await zip.file('ppt/slides/slide1.xml')!.async('string');
    const xml2 = await zip.file('ppt/slides/slide2.xml')!.async('string');
    const xml3 = await zip.file('ppt/slides/slide3.xml')!.async('string');
    expect(xml1).toContain('first-shared');
    expect(xml1).toContain('first-first');
    expect(xml1).not.toContain('first-second');
    expect(xml2).toContain('first-shared');
    expect(xml2).toContain('first-second');
    expect(xml2).not.toContain('first-first');
    expect(xml1).toContain('原第 1 页 · 步骤 1/2');
    expect(xml2).toContain('原第 1 页 · 步骤 2/2');
    expect(xml3).toContain('ppaction://hlinksldjump');
    expect(await zip.file('ppt/slides/_rels/slide1.xml.rels')!.async('string')).toContain('Target="slide3.xml"');
    expect(await zip.file('ppt/slides/_rels/slide3.xml.rels')!.async('string')).toContain('Target="slide1.xml"');
    expect(await zip.file('ppt/notesSlides/notesSlide3.xml')!.async('string')).toContain('讲稿-last');
    expect(scenes).toEqual(before);
  });

  it('keeps legacy slides as one page each without relationship footer labels', async () => {
    const blob = await buildPptxBlob([slide('legacy')], [], 0.5625, 1000, 100, 100 / 72);
    const zip = await JSZip.loadAsync(await blob.arrayBuffer());
    expect(Object.keys(zip.files).filter((path) => /^ppt\/slides\/slide\d+\.xml$/.test(path))).toHaveLength(1);
    const xml = await zip.file('ppt/slides/slide1.xml')!.async('string');
    expect(xml).toContain('legacy-first');
    expect(xml).toContain('legacy-second');
    expect(xml).not.toContain('步骤');
  });
});
