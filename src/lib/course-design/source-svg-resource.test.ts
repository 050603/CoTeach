// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { adoptedSourceSvgResources, passiveSourceSvg, projectReferencedSourceSvgFigures, readSourceSvgImage } from './source-svg-resource';
import { buildSpokenSectionRequest, generateSpokenTeachingBlueprint, PREVIOUS_COHERENT_PRESENTATION_SPOKEN_SECTION_POLICY } from './teaching-section-authoring';
import { buildAuthoringExcerptCatalog } from './knowledge-authoring';
import { normalizeTeachingMaterialSelection } from './teaching-material-selection';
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

function referencedFigureInput(): TeachingBlueprintInput {
  const paragraph = '行动的结果经反馈进入下一次决策，如图5-1所示。';
  const identity = { textbookId: 'book', textbookTitle: '教材', revisionId: 'r1', revisionVersion: 1,
    sectionId: 'section', sectionPath: ['反馈'] };
  const input: TeachingBlueprintInput = { courseTitle: '反馈', subject: '信息科技', grade: '高中',
    learningObjectives: ['解释行动反馈'], projectContext: '', assessmentMode: 'adaptive', generationMode: 'standard',
    totalDurationSec: 300, resourceCapabilities: { imageGenerationEnabled: false, videoGenerationEnabled: false },
    knowledgePoints: [{ id: 'k1', name: '反馈', description: '', level: 'core', evidenceItemIds: ['e1'] }],
    sectionPlans: [{ title: '反馈', knowledgePointIds: ['k1'], teachingBudgetSec: 264 }],
    sourceEvidence: { schemaVersion: 2, version: 1, fingerprint: 'original', createdAt: '', retrievalMode: 'hybrid', selections: [], mappings: [], warnings: [],
      items: [{ id: 'e1', kind: 'source-block', title: '反馈', content: paragraph,
        source: { ...identity, sourceBlockId: 'paragraph', quote: paragraph, sourceBlockPosition: 10 },
        completeSourceBlocks: [paragraph, svg, '图5-1 行动反馈闭环', '另一个无关示例不应恢复。'].map((content, index) => {
          const sourceBlockId = ['paragraph', 'figure', 'caption', 'unrelated'][index]!;
          return { sourceBlockId, content, source: { ...identity, sourceBlockId, sourceBlockPosition: 10 + index } };
        }) }] } };
  const block = buildAuthoringExcerptCatalog(input.sourceEvidence).evidenceItems[0]!.blocks[0]!;
  input.knowledgePoints[0]!.teachingSelection = normalizeTeachingMaterialSelection({ schemaVersion: 1, purpose: '解释行动反馈',
    excerptRefs: [{ evidenceItemId: 'e1', sourceBlockId: block.sourceBlockId, excerptId: block.wholeBlockExcerptId }] },
  input.sourceEvidence, ['e1']);
  return input;
}

describe('inline original figures referenced by selected teaching evidence', () => {
  it('restores only the uniquely addressed original asset and caption after prose selection', () => {
    const input = referencedFigureInput(), before = structuredClone(input);
    const historic = buildSpokenSectionRequest(input, 0, [], PREVIOUS_COHERENT_PRESENTATION_SPOKEN_SECTION_POLICY);
    expect(historic.sourceBlocks.map(block => block.id)).toEqual(['e1:paragraph']);
    const current = buildSpokenSectionRequest(input, 0), sent = JSON.parse(current.prompt);
    expect(current.sourceBlocks.map(block => block.id)).toEqual(['e1:paragraph', 'e1:figure', 'e1:caption']);
    expect(current.sourceBlocks[1]!.text).toBe(svg);
    expect(sent.sourceFigures).toEqual([expect.objectContaining({ sourceRef: 'e1:figure', captionSourceRef: 'e1:caption',
      referencedBy: ['e1:paragraph'], width: 680, height: 250, required: true,
      resourceNeed: { kind: 'source-image', sourceRef: 'e1:figure', captionSourceRef: 'e1:caption',
        preserveOriginal: true, purpose: '图5-1 行动反馈闭环', required: true } })]);
    expect(current.system).toContain('不重绘原生图或生成图替代');
    expect(historic.system).not.toContain('sourceFigures 是已采用正文明确引用的同源原图目录');
    expect(current.system).toContain('原图页仍须通过 displayGroups 展示本页核心讲授要点、区别或结论，不能只有图片');
    expect(current.system).toContain('sourceRef、captionSourceRef 与原始 caption 保留为内部来源身份');
    expect(current.system).toContain('displayGroups 与 segments 直接解释图中内容，不写“教材图”“图5-1”“来自教材”“这是教材图片”等图号或来源宣告，不复制原图注作为显示标题');
    expect(current.system).toContain('原图本体及其中原有的语义标签保持不变');
    expect(historic.system).not.toContain('原始 caption 保留为内部来源身份');
    expect(current.fingerprint).not.toBe(historic.fingerprint);
    expect(input).toEqual(before);
  });

  it.each(['unreferenced', 'wrong-number', 'other-section', 'other-revision', 'not-adjacent', 'unsafe', 'ambiguous', 'invented-reference'] as const)(
    'does not infer an original figure from %s evidence', kind => {
      const input = referencedFigureInput();
      const historic = buildSpokenSectionRequest(input, 0, [], PREVIOUS_COHERENT_PRESENTATION_SPOKEN_SECTION_POLICY);
      const item = input.sourceEvidence!.items[0]!, originals = item.completeSourceBlocks!;
      if (kind === 'unreferenced') {
        item.source.quote = originals[0]!.content = '行动结果影响下一次决策。';
        historic.sourceBlocks[0]!.text = originals[0]!.content;
      }
      if (kind === 'wrong-number') originals[2]!.content = '图5-2 行动反馈闭环';
      if (kind === 'other-section') originals[1]!.source!.sectionId = originals[2]!.source!.sectionId = 'another';
      if (kind === 'other-revision') originals[1]!.source!.revisionId = originals[2]!.source!.revisionId = 'r2';
      if (kind === 'not-adjacent') originals[2]!.source!.sourceBlockPosition = 99;
      if (kind === 'unsafe') originals[1]!.content = svg.replace('</svg>', '<script>alert(1)</script></svg>');
      if (kind === 'ambiguous') originals.push(...originals.slice(1, 3).map((block, index) => ({ ...structuredClone(block),
        sourceBlockId: `${block.sourceBlockId}-duplicate`, source: { ...block.source!, sourceBlockPosition: 20 + index } })));
      if (kind === 'invented-reference') historic.sourceBlocks[0]!.text = '伪造正文声称引用图5-1。';
      const projected = projectReferencedSourceSvgFigures(historic.sourceBlocks, input.sourceEvidence);
      expect(projected.sourceFigures).toEqual([]);
      expect(projected.sourceBlocks).toEqual(historic.sourceBlocks);
    });

  it('delivers the selected original through source40, outline and native image mapping without image generation', async () => {
    const input = referencedFigureInput();
    const author = vi.fn(async (request: ReturnType<typeof buildSpokenSectionRequest>) => {
      const figure = JSON.parse(request.prompt).sourceFigures[0];
      return JSON.stringify({ learningObjective: '解释行动反馈', assessmentPlan: { questionTypes: ['single', 'multiple'] },
        pages: [{ title: '行动反馈闭环', type: 'slide', description: '观察教材原图中的反馈返回路径',
          teachingObjective: '解释行动反馈如何参与后续决策',
          displayGroups: [{ kind: 'statement', text: '行动结果经反馈进入下一次决策。' }], teachingMaterials: [],
          visualRelationship: { kind: 'statement', preferredForm: 'image', description: '教材原始闭环图承担完整关系' },
          resourceNeeds: [figure.resourceNeed], caseObservation: { kind: 'none', imageWouldHelp: false, reason: '使用已提供的原始SVG图，无需生成场景图。' },
          segments: [{ id: 's1', kind: 'mechanism', text: '行动结果经反馈进入下一次决策，请沿教材原图的返回路径观察。',
            knowledgePointIds: ['k1'], sourceRefs: ['e1:paragraph'], materialIds: [] }] }] });
    });
    const blueprint = await generateSpokenTeachingBlueprint(input, 'original-source40', author);
    const restored = revalidateStoredTeachingBlueprint(blueprint, input);
    expect(restored.issues).toEqual([]);
    expect(restored.blueprint).toBeDefined();
    const outline = teachingBlueprintToOutlines(restored.blueprint!, '中文')[0]!;
    const need = outline.teachingBrief!.resourceNeeds![0]!;
    expect(need.sourceImage).toMatchObject({ sourceRef: 'e1:figure', captionSourceRef: 'e1:caption', caption: '图5-1 行动反馈闭环' });
    expect(Buffer.from(need.sourceImage!.src.split(',')[1]!, 'base64').toString('utf8')).toBe(svg);
    expect(outline.keyPoints).toEqual(['行动结果经反馈进入下一次决策。']);
    expect(outline.mediaGenerations).toBeUndefined();
    expect(outline.suggestedImageIds).toEqual([need.assetId]);
    const media = await nativeLectureImages(outline, {});
    expect(media.images).toEqual([expect.objectContaining({ id: need.assetId, required: true, width: 680, height: 250 })]);
    expect(missingRequiredTextbookImageIds({ elements: [] }, media.images)).toEqual([need.assetId]);
    expect(author).toHaveBeenCalledTimes(1);
  });
});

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
