// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { adoptedSourceSvgResources, passiveSourceSvg, readSourceSvgImage } from './source-svg-resource';
import { buildSpokenSectionRequest, generateSpokenTeachingBlueprint } from './teaching-section-authoring';
import { revalidateStoredTeachingBlueprint, teachingBlueprintToOutlines, type TeachingBlueprintInput } from './teaching-blueprint';
import { nativeLectureImages } from '@/lib/openmaic/generation/slide-native-authoring';
import { missingRequiredTextbookImageIds } from '@/lib/openmaic/server/classroom-generation';

// The minimal source retains the real regression's native labels, marker and
// return path. It is original teaching material, not an image-generation plan.
const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 680 250" width="100%" role="img" aria-label="反馈闭环">'
  + '<rect x="20" y="40" width="120" height="60" fill="#eef2f7"/>'
  + '<text x="80" y="75" text-anchor="middle" font-size="18">决策</text>'
  + '<text x="400" y="75" font-size="18">行动与反馈</text>'
  + '<line x1="140" y1="70" x2="390" y2="70" stroke="#475569" marker-end="url(#arrow)"/>'
  + '<path d="M400 100 L400 180 L80 180 L80 105" fill="none" stroke="#7c3aed" stroke-dasharray="5 4" marker-end="url(#arrow)"/>'
  + '<defs><marker id="arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">'
  + '<path d="M0 0 L8 4 L0 8 z" fill="#475569"/></marker></defs></svg>';
const source = { evidenceItemId: 'e1', textbookId: 'book', revisionId: 'r1', sourceBlockIds: ['figure'] };
const blocks = [{ id: 'e1:figure', text: svg, source },
  { id: 'e1:caption', text: '图示：行动反馈进入下一次决策。', source: { ...source, sourceBlockIds: ['caption'] } }];
const request = () => ({ prompt: JSON.stringify({ sourceBlocks: blocks }), sourceBlocks: structuredClone(blocks) });
const adoption = () => [{ kind: 'source-svg', sourceRef: 'e1:figure', contentFrom: 'sourceBlocks',
  preserveOriginal: true, captionSourceRef: 'e1:caption' }];

describe('explicitly adopted inline textbook SVG', () => {
  it('preserves the full original as a required existing image with stable source identity and caption', () => {
    const diagnostics = new Set<string>(), original = request();
    const before = structuredClone(original);
    const needs = adoptedSourceSvgResources(adoption(), original, diagnostics, '闭环');
    expect(needs).toHaveLength(1);
    expect(needs[0]).toMatchObject({ kind: 'source-image', required: true, assetId: expect.stringMatching(/^source_svg_/u),
      sourceImage: { sourceRef: 'e1:figure', width: 680, height: 250, captionSourceRef: 'e1:caption', caption: blocks[1]!.text } });
    expect(Buffer.from(needs[0]!.sourceImage!.src.split(',')[1]!, 'base64').toString('utf8')).toBe(svg);
    expect(readSourceSvgImage(needs[0]!.sourceImage, needs[0]!.assetId)).toEqual(needs[0]!.sourceImage);
    expect(adoptedSourceSvgResources([...adoption(), ...adoption()], original, diagnostics, '闭环')).toEqual(needs);
    expect(diagnostics.size).toBe(0);
    expect(original).toEqual(before);
  });

  it.each([
    { name: 'sourceBlockId/useOriginal', resource: { kind: 'source-svg', sourceBlockId: 'e1:figure', useOriginal: true, caption: blocks[1]!.text } },
    { name: 'sourceBlockId/preserveOriginal', resource: { kind: 'source-svg', sourceBlockId: 'e1:figure', preserveOriginal: true, caption: blocks[1]!.text } },
    { name: 'consistent contentRef', resource: { kind: 'source-svg', sourceBlockId: 'e1:figure',
      contentRef: { field: 'sourceBlocks', id: 'e1:figure', property: 'text' }, preserveOriginal: true, caption: blocks[1]!.text } },
    { name: 'contentRef alone', resource: { kind: 'source-svg',
      contentRef: { field: 'sourceBlocks', id: 'e1:figure', property: 'text' }, useOriginal: true, caption: blocks[1]!.text } },
    { name: 'all explicit addresses', resource: { kind: 'source-svg', sourceRef: 'e1:figure', sourceBlockId: 'e1:figure',
      contentRef: { field: 'sourceBlocks', id: 'e1:figure', property: 'text' }, preserveOriginal: true, useOriginal: true, contentFrom: 'sourceBlocks' } },
  ])('normalizes the explicit original address $name without changing source bytes', ({ resource }) => {
    const diagnostics = new Set<string>();
    const [expected] = adoptedSourceSvgResources(adoption(), request(), diagnostics, '闭环');
    const [actual] = adoptedSourceSvgResources([resource], request(), diagnostics, '闭环');
    expect(actual).toMatchObject({ assetId: expected!.assetId, required: true,
      sourceImage: { sourceRef: 'e1:figure', src: expected!.sourceImage!.src, width: 680, height: 250 } });
    if ('caption' in resource) expect(actual!.sourceImage!.caption).toBe(blocks[1]!.text);
    expect(diagnostics.size).toBe(0);
  });

  it.each([
    { sourceRef: 'e1:figure', sourceBlockId: 'e1:caption', useOriginal: true },
    { sourceRef: 'e1:figure', contentRef: { field: 'sourceBlocks', id: 'e1:caption', property: 'text' }, useOriginal: true },
    { sourceBlockId: 'e1:figure', contentRef: { field: 'otherSource', id: 'e1:figure', property: 'text' }, preserveOriginal: true },
    { sourceBlockId: 'e1:figure', contentRef: { field: 'sourceBlocks', id: 'e1:figure', property: 'summary' }, preserveOriginal: true },
    { sourceBlockId: 'e1:figure', contentFrom: 'narration', preserveOriginal: true },
    { sourceBlockId: 'e1:figure', preserveOriginal: false, useOriginal: true },
    { sourceBlockId: 'e1:figure', preserveOriginal: true, useOriginal: false },
    { sourceBlockId: 'e1:figure', useOriginal: false },
  ])('leaves conflicting source addresses and explicit non-original decisions unbound', resource => {
    const diagnostics = new Set<string>();
    expect(adoptedSourceSvgResources([{ kind: 'source-svg', ...resource }], request(), diagnostics, '闭环')).toEqual([]);
    expect([...diagnostics].join()).toContain('未获得本次已提供来源身份或不符合静态图片边界');
  });

  it.each([
    { kind: 'source-svg', sourceBlockId: 'e1:figure', useOriginal: true },
    { kind: 'source-svg', contentRef: { field: 'sourceBlocks', id: 'e1:figure', property: 'text' }, preserveOriginal: true },
  ])('never resolves an address absent from the actual sent source directory', resource => {
    const current = request();
    current.prompt = JSON.stringify({ sourceBlocks: [blocks[1]] });
    const diagnostics = new Set<string>();
    expect(adoptedSourceSvgResources([resource], current, diagnostics, '闭环')).toEqual([]);
    expect(diagnostics.size).toBe(1);
  });

  it.each(['unmatched', 'ambiguous', 'different-revision'] as const)('keeps the image without claiming an unverified %s literal caption', mode => {
    const current = request();
    if (mode === 'unmatched') current.sourceBlocks[1]!.text += ' ';
    if (mode === 'ambiguous') current.sourceBlocks.push({ ...structuredClone(blocks[1]!), id: 'e1:other-caption',
      source: { ...source, sourceBlockIds: ['other-caption'] } });
    if (mode === 'different-revision') current.sourceBlocks[1]!.source.revisionId = 'r2';
    current.prompt = JSON.stringify({ sourceBlocks: current.sourceBlocks });
    const diagnostics = new Set<string>();
    const [need] = adoptedSourceSvgResources([{ kind: 'source-svg', sourceBlockId: 'e1:figure',
      preserveOriginal: true, caption: blocks[1]!.text }], current, diagnostics, '闭环');
    expect(need).toMatchObject({ kind: 'source-image', required: true, sourceImage: { sourceRef: 'e1:figure' } });
    expect(need!.sourceImage).not.toHaveProperty('caption');
    expect(need!.sourceImage).not.toHaveProperty('captionSourceRef');
    expect([...diagnostics].join()).toContain('图注文字未在本次同教材版本原文中唯一匹配');
  });

  it.each(['not-sent', 'wrong-revision', 'changed-text', 'missing-decision'] as const)(
    'retains an explicit unbound diagnostic instead of inventing an image for %s', (kind) => {
      const current = request(), declared = adoption();
      if (kind === 'not-sent') current.prompt = JSON.stringify({ sourceBlocks: [blocks[1]] });
      if (kind === 'wrong-revision') current.sourceBlocks[0]!.source.revisionId = 'other';
      if (kind === 'changed-text') current.sourceBlocks[0]!.text = svg.replace('决策', '替换');
      if (kind === 'missing-decision') declared[0]!.preserveOriginal = false;
      const diagnostics = new Set<string>();
      expect(adoptedSourceSvgResources(declared, current, diagnostics, '闭环')).toEqual([]);
      expect([...diagnostics].join()).toContain('未获得本次已提供来源身份或不符合静态图片边界');
    },
  );

  it.each([
    '<script>alert(1)</script>', '<foreignObject><p>html</p></foreignObject>',
    '<use href="https://example.invalid/private.svg#object"/>',
    '<use href="&#x68;ttps://example.invalid/private.svg#object"/>',
    '<rect onclick="alert(1)"/>', '<rect fill="url(https://example.invalid/pixel)"/>',
    '<style>@import "https://example.invalid/font";</style>',
    '<image href="file:///etc/passwd"/>',
  ])('rejects active or external SVG material without executing or fetching it: %s', (unsafe) => {
    const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
    try {
      const value = svg.replace('</svg>', `${unsafe}</svg>`);
      expect(passiveSourceSvg(value)).toBeUndefined();
      const current = request();
      current.sourceBlocks[0]!.text = value;
      current.prompt = JSON.stringify({ sourceBlocks: current.sourceBlocks });
      const diagnostics = new Set<string>();
      expect(adoptedSourceSvgResources(adoption(), current, diagnostics, '闭环')).toEqual([]);
      expect(diagnostics.size).toBe(1);
      expect(fetch).not.toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); }
  });

  it('refuses malformed XML, doctypes and forged runtime image identities', () => {
    for (const value of [svg.replace('</defs>', ''), '<!DOCTYPE svg>' + svg, svg.replace('width="100%"', 'width="100%" width="500"')]) {
      expect(passiveSourceSvg(value)).toBeUndefined();
    }
    const [need] = adoptedSourceSvgResources(adoption(), request(), new Set(), '闭环');
    expect(readSourceSvgImage(need!.sourceImage, 'different-id')).toBeUndefined();
    expect(readSourceSvgImage({ ...need!.sourceImage, src: 'https://example.invalid/unsafe.svg' }, need!.assetId)).toBeUndefined();
  });

  it('survives compilation, saved-blueprint validation and outline projection, then enters required-image checks', async () => {
    const input: TeachingBlueprintInput = { courseTitle: '决策闭环', subject: '信息科技', grade: '高中',
      learningObjectives: ['解释反馈'], projectContext: '', assessmentMode: 'adaptive', generationMode: 'standard', totalDurationSec: 300,
      knowledgePoints: [{ id: 'k1', name: '反馈', description: '', level: 'core', evidenceItemIds: ['e1'] }],
      sectionPlans: [{ title: '反馈', knowledgePointIds: ['k1'], teachingBudgetSec: 264 }],
      sourceEvidence: { schemaVersion: 2, version: 1, fingerprint: 'source-v1', createdAt: '', retrievalMode: 'hybrid', selections: [], mappings: [], warnings: [],
        items: [{ id: 'e1', kind: 'source-block', title: '闭环', content: '完整闭环图',
          source: { textbookId: 'book', textbookTitle: '教材', revisionId: 'r1', revisionVersion: 1, sectionPath: ['反馈'], sourceBlockId: 'figure' },
          completeSourceBlocks: [{ sourceBlockId: 'figure', content: svg }, { sourceBlockId: 'caption', content: blocks[1]!.text }] }] } };
    const paidResponse = JSON.stringify({ learningObjective: '解释反馈', pages: [{ title: '行动产生反馈', type: 'slide',
      description: '直接观察完整反馈闭环', keyPoints: ['行动的结果进入下一次决策。'], teachingObjective: '解释行动如何改变后续决策',
      segmentIds: ['s1'], adoptedResources: adoption() }],
      segments: [{ id: 's1', kind: 'concept', text: '沿图中的行动和返回路径，观察行动结果如何进入下一次决策。', knowledgePointIds: ['k1'], sourceRefs: ['e1:figure'] }] });
    const author = vi.fn(async () => paidResponse);
    const blueprint = await generateSpokenTeachingBlueprint(input, 'input', author);
    const rechecked = revalidateStoredTeachingBlueprint(blueprint, input);
    expect(rechecked.blueprint).toBeDefined();
    expect(author).toHaveBeenCalledTimes(1);
    const outline = teachingBlueprintToOutlines(rechecked.blueprint!, '中文')[0]!;
    const need = outline.teachingBrief!.resourceNeeds![0]!;
    expect(outline.suggestedImageIds).toEqual([need.assetId]);
    expect(outline.visualIntent!.resourceRefs).toContainEqual(expect.objectContaining({ resourceId: need.assetId, kind: 'source-image', required: true }));
    expect(outline.mediaGenerations).toBeUndefined();
    expect(outline.teachingBrief!.manuscript?.segmentIds).toHaveLength(1);
    const media = await nativeLectureImages(outline, {});
    expect(media.images).toHaveLength(1);
    expect(media.images[0]).toMatchObject({ id: need.assetId, src: need.sourceImage!.src, required: true, width: 680, height: 250 });
    expect(media.visionImageMapping[need.assetId!]).toMatch(/^data:image\/png;base64,/u);
    expect(missingRequiredTextbookImageIds({ elements: [] }, media.images)).toEqual([need.assetId]);
    expect(missingRequiredTextbookImageIds({ elements: [{ id: 'placed', type: 'image', left: 50, top: 120,
      width: 680, height: 250, rotate: 0, fixedRatio: true, src: media.imageMapping[need.assetId!]! }] }, media.images)).toEqual([]);
    expect(buildSpokenSectionRequest(input, 0).sourceBlocks[0]!.text).toBe(svg);
  });
});
