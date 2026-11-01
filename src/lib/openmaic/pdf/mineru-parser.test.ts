import { describe, expect, it } from 'vitest';
import { extractMinerUArtifact, extractMinerUResult } from './mineru-parser';
import { parsedPdfToDocumentArtifact, documentArtifactToParsedPdfContent } from '../document/pdf-compat';

describe('MinerU structured artifact contract', () => {
  it('retains exact tables, formulas, image captions, locations and raw metadata', () => {
    const result = extractMinerUResult({ md_content: '# Compatibility', images: { 'x.png': 'data:image/png;base64,YQ==' }, content_list: [
      { type: 'text', text: 'Chapter', text_level: 0, page_idx: 2, bbox: [10, 20, 900, 100] },
      { type: 'table', page_idx: 2, bbox: [10, 100, 900, 400], table_caption: ['Table 1'], table_body: '<table><tr><td rowspan="2">A&amp;B</td><td>42</td></tr></table>' },
      { type: 'equation', text: 'x = \\frac{1}{2}', page_idx: 2, bbox: [10, 400, 900, 500] },
      { type: 'image', img_path: 'images/x.png', image_caption: ['Figure 2', 'Second caption line'], page_idx: 2, bbox: [10, 500, 900, 900] },
    ] });
    const artifact = parsedPdfToDocumentArtifact(result, { buffer: Buffer.from(''), mimeType: 'application/pdf', config: { providerId: 'mineru-cloud' } });
    expect(artifact.blocks).toHaveLength(4);
    expect(result.metadata!.pageCount).toBe(3);
    expect(artifact.blocks[0]).toMatchObject({ type: 'text', pageNumber: 3, bbox: { x: 0.01, y: 0.02, width: 0.89, height: 0.08 } });
    expect(artifact.blocks[1].metadata!.data).toEqual([['A&B', '42']]);
    expect(artifact.blocks[1].html).toContain('rowspan="2"');
    expect(artifact.blocks[2].text).toBe('x = \\frac{1}{2}');
    expect(artifact.assets[0]).toMatchObject({ pageNumber: 3, description: 'Figure 2\nSecond caption line', metadata: { blockId: 'mineru-block-3' } });
    expect(documentArtifactToParsedPdfContent(artifact).metadata!.documentArtifact).toMatchObject({ blocks: artifact.blocks });
  });
  it('recovers real geometry only from a unique same-page middle JSON match', () => {
    const artifact = extractMinerUArtifact({
      content_list: [{ type: 'text', text: 'Exact source 42', page_idx: 0 }, { type: 'text', text: 'Unmatched', page_idx: 0 }],
      middle_json: { pdf_info: [{ page_idx: 0, page_size: [600, 800], para_blocks: [{ type: 'text', bbox: [60, 80, 540, 160], lines: [{ spans: [{ content: 'Exact source 42' }] }] }] }] },
    });
    expect(artifact.blocks[0]).toMatchObject({ bbox: { x: 0.1, y: 0.1, width: 0.8, height: 0.1 }, metadata: { reviewStatus: 'accepted' } });
    expect(artifact.blocks[0].metadata!.raw).toMatchObject({ geometrySource: 'middle-json', originalPointBbox: [60, 80, 540, 160] });
    expect(artifact.blocks[1].bbox).toBeUndefined();
  });
  it('never fabricates missing page, coordinates or confidence', () => {
    const artifact = extractMinerUArtifact({ content_list: [{ type: 'text', text: 'unlocated' }] });
    expect(artifact.blocks[0].pageNumber).toBeUndefined();
    expect(artifact.blocks[0].bbox).toBeUndefined();
    expect(artifact.blocks[0].metadata!.confidence).toBeUndefined();
    expect(artifact.blocks[0].metadata!.reviewStatus).toBe('needs_review');
    expect(artifact.blocks[0].metadata!.diagnosticCodes).toEqual(['MISSING_BBOX', 'MISSING_PAGE_NUMBER']);
  });
  it('keeps Markdown-only responses explicitly unlocated and pending review', () => {
    const result = extractMinerUResult({ md_content: 'Usable legacy text' });
    expect(result.text).toBe('Usable legacy text');
    const artifact = result.metadata!.documentArtifact as ReturnType<typeof extractMinerUArtifact>;
    expect(artifact.blocks[0]).toMatchObject({ type: 'markdown', metadata: { reviewStatus: 'needs_review' } });
  });
  it('supports grouped-by-page Content List V2 and preserves low confidence diagnosis', () => {
    const artifact = extractMinerUArtifact({ content_list: [[{ type: 'text', text: 'uncertain', bbox: [1, 2, 300, 100], confidence: 0.3 }], [], [{ type: 'text', text: 'last', bbox: [1, 2, 300, 100] }]] });
    expect(artifact.blocks.map((block) => block.pageNumber)).toEqual([1, 3]);
    expect(artifact.blocks[0].metadata!.diagnosticCodes).toContain('LOW_CONFIDENCE');
  });
  it('reads real typed V2 title and paragraph payloads without inserting newlines between spans', () => {
    const title = { type: 'title', content: { title_content: [{ type: 'text', content: '1 ' }, { type: 'text', content: 'Scope' }], level: 1 }, bbox: [10, 20, 900, 100] };
    const paragraph = { type: 'paragraph', content: { paragraph_content: [{ type: 'text', content: 'The result is ' }, { type: 'text', content: '42, ' }, { type: 'hyperlink', content: 'not 24.', url: 'https://example.test' }] }, bbox: [10, 120, 900, 240] };
    const artifact = extractMinerUArtifact({ content_list: [[title, paragraph], [], [{ type: 'paragraph', content: { paragraph_content: [{ type: 'text', content: 'Last page.' }] }, bbox: [10, 20, 900, 100] }]] });
    expect(artifact.blocks[0]).toMatchObject({ type: 'text', text: '1 Scope', pageNumber: 1, metadata: { headingLevel: 0, originalHeadingLevel: 1, reviewStatus: 'accepted' } });
    expect(artifact.blocks[0].metadata!.raw).toMatchObject(title);
    expect(artifact.blocks[1].text).toBe('The result is 42, not 24.');
    expect(artifact.blocks.map(block => block.pageNumber)).toEqual([1, 1, 3]);
    expect(artifact.blocks[1].bbox).toEqual({ x: 0.01, y: 0.12, width: 0.89, height: 0.12 });
    expect(artifact.blocks[1].metadata!.confidence).toBeUndefined();
  });
  it('reads V2 table HTML and formula expression with screenshot paths, captions and footnotes', () => {
    const artifact = extractMinerUArtifact({ images: { 'table.png': 'data:image/png;base64,YQ==', 'formula.png': 'data:image/png;base64,Yg==' }, content_list: [[
      { type: 'table', content: { image_source: { path: 'images/table.png' }, html: '<table><tr><td rowspan="2">A&amp;B</td><td>42</td></tr></table>', table_caption: [{ type: 'text', content: 'Table 1' }], table_footnote: [{ type: 'text', content: 'Condition A only.' }], table_type: 'complex_table', table_nest_level: 1 }, bbox: [10, 10, 900, 300] },
      { type: 'equation_interline', content: { math_content: 'x = \\frac{1}{2}', math_type: 'latex', image_source: { path: 'images/formula.png' } }, bbox: [10, 400, 900, 500] },
    ]] });
    expect(artifact.blocks[0]).toMatchObject({ type: 'table', text: 'A&B\t42', metadata: { data: [['A&B', '42']], caption: 'Table 1', footnotes: 'Condition A only.', tableType: 'complex_table', tableNestLevel: 1, reviewStatus: 'accepted' } });
    expect(artifact.blocks[0].html).toContain('rowspan="2"');
    expect(artifact.blocks[1]).toMatchObject({ type: 'formula', text: 'x = \\frac{1}{2}', metadata: { mathType: 'latex', reviewStatus: 'accepted' } });
    expect(artifact.assets.map(asset => asset.metadata!.originalPath)).toEqual(['images/table.png', 'images/formula.png']);
    expect(artifact.assets.every(asset => asset.pageNumber === 1)).toBe(true);
  });
  it('reads V2 image and chart payloads, preserving captions, descriptions, raw spans and assets', () => {
    const artifact = extractMinerUArtifact({ images: { 'image.png': 'data:image/png;base64,YQ==', 'chart.png': 'data:image/png;base64,Yg==' }, content_list: [[
      { type: 'image', content: { image_source: { path: 'images/image.png' }, image_caption: [{ type: 'text', content: 'Figure ' }, { type: 'text', content: '1' }], image_footnote: [{ type: 'text', content: 'Units: mm.' }] }, bbox: [10, 20, 500, 500] },
      { type: 'chart', content: { image_source: { path: 'images/chart.png' }, chart_caption: [{ type: 'text', content: 'Chart 2' }], content: [{ type: 'text', content: 'Measured 25.' }] }, bbox: [500, 20, 900, 500] },
    ]] });
    expect(artifact.blocks.map(block => block.type)).toEqual(['image', 'image']);
    expect(artifact.blocks[0]).toMatchObject({ text: 'Figure 1', metadata: { caption: 'Figure 1', footnotes: 'Units: mm.', reviewStatus: 'accepted' } });
    expect(artifact.blocks[1]).toMatchObject({ text: 'Measured 25.\nChart 2', metadata: { description: 'Measured 25.' } });
    expect(artifact.assets[0]).toMatchObject({ pageNumber: 1, description: 'Figure 1' });
  });
  it('reads V2 lists, indexes, code, algorithms and page auxiliaries without inventing markers', () => {
    const artifact = extractMinerUArtifact({ content_list: [[
      { type: 'list', content: { attribute: 'ordered', list_items: [{ item_content: [{ type: 'text', content: 'Keep 42.' }], prefix: '1. ' }, { item_content: [{ type: 'text', content: 'No marker was provided.' }] }] }, bbox: [10, 10, 900, 100] },
      { type: 'index', content: { list_items: [{ item_content: [{ type: 'text', content: 'Scope 3' }], anchor: 'scope' }] }, bbox: [10, 100, 900, 200] },
      { type: 'code', content: { code_content: [{ type: 'text', content: 'value = 42\nassert value != 24' }], code_language: 'python', code_caption: [{ type: 'text', content: 'Sample' }] }, bbox: [10, 200, 900, 400] },
      { type: 'algorithm', content: { algorithm_content: [{ type: 'text', content: 'Keep the original step order.' }] }, bbox: [10, 400, 900, 500] },
      { type: 'page_header', content: { page_header_content: [{ type: 'text', content: 'Running title' }] }, bbox: [10, 0, 900, 10] },
      { type: 'page_number', content: { page_number_content: [{ type: 'text', content: '3' }] }, bbox: [450, 900, 500, 950] },
      { type: 'page_footnote', content: { page_footnote_content: [{ type: 'text', content: 'Required condition.' }] }, bbox: [10, 800, 900, 900] },
    ]] });
    expect(artifact.blocks[0]).toMatchObject({ text: '1. Keep 42.\nNo marker was provided.', metadata: { listAttribute: 'ordered' } });
    expect(artifact.blocks[1]).toMatchObject({ text: 'Scope 3', metadata: { isDirectory: true } });
    expect(artifact.blocks[2]).toMatchObject({ text: 'value = 42\nassert value != 24', metadata: { codeLanguage: 'python', caption: 'Sample' } });
    expect(artifact.blocks[3].text).toBe('Keep the original step order.');
    expect(artifact.blocks[4].metadata!.isHeaderFooter).toBe(true);
    expect(artifact.blocks[5].metadata!.isHeaderFooter).toBe(true);
    expect(artifact.blocks[6]).toMatchObject({ text: 'Required condition.' });
    expect(artifact.blocks[6].metadata!.isHeaderFooter).toBeUndefined();
  });
  it('flags unknown V2 content, missing screenshots and zero or absent confidence without fabricating success', () => {
    const artifact = extractMinerUArtifact({ content_list: [[
      { type: 'future_type', content: { future_content: [{ type: 'text', content: 'Retained only in raw.' }] }, bbox: [10, 20, 900, 100] },
      { type: 'image', content: { image_source: { path: 'images/missing.png' }, image_caption: [{ type: 'text', content: 'Preserved caption.' }] }, bbox: [10, 100, 900, 500] },
      { type: 'paragraph', content: { paragraph_content: [{ type: 'text', content: 'Low confidence.' }] }, confidence: 0, bbox: [10, 500, 900, 600] },
    ]] });
    expect(artifact.blocks[0].metadata!.diagnosticCodes).toContain('UNSUPPORTED_V2_CONTENT_TYPE');
    expect(artifact.blocks[0].metadata!.raw).toMatchObject({ type: 'future_type' });
    expect(artifact.blocks[1].metadata!.diagnosticCodes).toContain('MISSING_IMAGE_ASSET');
    expect(artifact.diagnostics!.some(issue => issue.message.includes('MISSING_IMAGE_ASSET'))).toBe(true);
    expect(artifact.blocks[1].metadata!.confidence).toBeUndefined();
    expect(artifact.blocks[2].metadata).toMatchObject({ confidence: 0, reviewStatus: 'needs_review' });
  });
  it('marks legacy V1 page numbers and headers as auxiliary source blocks', () => {
    const artifact = extractMinerUArtifact({ content_list: ['header', 'footer', 'page_number'].map(type => ({ type, text: 'auxiliary', page_idx: 0, bbox: [1, 2, 300, 100] })) });
    expect(artifact.blocks.every(block => block.metadata!.isHeaderFooter === true)).toBe(true);
  });

});
