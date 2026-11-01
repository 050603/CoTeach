// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { extractMinerUArtifact } from './mineru-parser';

const top = [60, 80, 540, 160], bottom = [60, 640, 540, 720];
const topBox = [100, 100, 900, 200], bottomBox = [100, 800, 900, 900];
function textBlock(text: string, position = bottom, extra = {}) {
  return { type: 'text', bbox: position, index: 0, lines: text ? [{ spans: [{ type: 'text', content: text }] }] : [], ...extra };
}
function page(page_idx: number, original: unknown[], merged: unknown[]) {
  return { page_idx, page_size: [600, 800], preproc_blocks: original, para_blocks: merged };
}

describe('MinerU physical-page provenance', () => {
  it('restores a continuation and removes its duplicate from the previous page while retaining raw responses', () => {
    const original = { type: 'text', text: 'First condition. Value is 42, not 24.', page_idx: 0, bbox: bottomBox };
    const artifact = extractMinerUArtifact({ content_list: [original,
      { type: 'text', text: '', page_idx: 1, bbox: topBox },
    ], middle_json: { pdf_info: [
      page(0, [textBlock('First condition.')], [textBlock(original.text)]),
      page(1, [textBlock('Value is 42, not 24.', top)], [textBlock('', top, { lines_deleted: true })]),
    ] } });
    expect(artifact.blocks.map(block => block.text)).toEqual(['First condition.', 'Value is 42, not 24.']);
    expect(artifact.blocks.map(block => block.pageNumber)).toEqual([1, 2]);
    expect(artifact.blocks[0].metadata!.raw).toEqual(original);
    expect(artifact.blocks[1]).toMatchObject({ bbox: { x: .1, y: .1, width: .8, height: .1 }, metadata: {
      reviewStatus: 'accepted', recovery: { status: 'succeeded', reasonCodes: ['CROSS_PAGE_MERGE'] },
      pageProvenance: { pageIndex: 1, pointBbox: top, pageSize: [600, 800] },
      continuation: { previous: { pageIndex: 0, bbox: bottomBox } },
    } });
  });

  it('preserves each physical table HTML, image, colspan and negative condition after a cross-page merge', () => {
    const first = '<table><tr><td colspan="2">42</td></tr></table>';
    const second = '<table><tr><td>Do not exceed 24</td></tr></table>';
    function table(html: string, position: number[], image: string, remove = false) {
      return { type: 'table', bbox: position, index: 0, blocks: [{ type: 'table_body', bbox: position,
        ...(remove ? { lines_deleted: true, lines: [] } : { lines: [{ spans: [{ type: 'table', html, image_path: image }] }] }),
      }] };
    }
    const artifact = extractMinerUArtifact({ content_list: [
      { type: 'table', table_body: first + second, page_idx: 0, bbox: bottomBox },
      { type: 'table', page_idx: 1, bbox: topBox },
    ], images: { 'first.png': 'data:image/png;base64,YQ==', 'second.png': 'data:image/png;base64,Yg==' }, middle_json: { pdf_info: [
      page(0, [table(first, bottom, 'images/first.png')], [table(first + second, bottom, 'images/first.png')]),
      page(1, [table(second, top, 'images/second.png')], [table('', top, '', true)]),
    ] } });
    expect(artifact.blocks.map(block => block.html)).toEqual([first, second]);
    expect(artifact.blocks[1].text).toBe('Do not exceed 24');
    expect(artifact.assets.map(asset => asset.pageNumber)).toEqual([1, 2]);
    expect(artifact.blocks.every(block => block.metadata!.reviewStatus === 'accepted')).toBe(true);
  });

  it('preserves a three-page paragraph chain without repeating the merged text', () => {
    const middle = { pdf_info: [
      page(0, [textBlock('A.')], [textBlock('A.B.C.')]),
      page(1, [textBlock('B.', top)], [textBlock('', top, { lines_deleted: true })]),
      page(2, [textBlock('C.', top)], [textBlock('', top, { lines_deleted: true })]),
    ] };
    const artifact = extractMinerUArtifact({ content_list: [
      { type: 'text', text: 'A.B.C.', page_idx: 0, bbox: bottomBox },
      { type: 'text', text: '', page_idx: 1, bbox: topBox },
      { type: 'text', text: '', page_idx: 2, bbox: topBox },
    ], middle_json: middle });
    expect(artifact.blocks.map(block => block.text)).toEqual(['A.', 'B.', 'C.']);
    expect(artifact.blocks[1].metadata!.continuation).toMatchObject({ previous: { pageIndex: 0 }, next: { pageIndex: 2 } });
  });
  it('retains a real caption as an independent source block with its own geometry', () => {
    const artifact = extractMinerUArtifact({ content_list: [{ type: 'table', table_caption: ['（二）合成学段'], table_body: '<table><tr><td>42</td></tr></table>', page_idx: 0, bbox: [100, 100, 900, 600] }],
      middle_json: { pdf_info: [page(0, [{ type: 'table', bbox: [60, 80, 540, 480], blocks: [
        { type: 'table_caption', bbox: [60, 80, 540, 100], lines: [{ spans: [{ type: 'text', content: '（二）合成学段' }] }] },
      ] }], [])] },
    });
    expect(artifact.blocks).toHaveLength(2);
    expect(artifact.blocks[0]).toMatchObject({ text: '（二）合成学段', pageNumber: 1,
      bbox: { x: .1, y: .1, width: .8, height: .025 }, metadata: { captionOf: 'mineru-block-0', rawType: 'table_caption' } });
    expect(artifact.blocks[1].type).toBe('table');
  });
  it('preserves line breaks and adjacent inline fragments when restoring English text', () => {
    const continuation = { ...textBlock('', top), lines: [
      { spans: [{ content: 'Value ' }, { content: 'is 42.' }] },
      { spans: [{ content: 'Not 24.' }] },
    ] };
    const artifact = extractMinerUArtifact({ content_list: [
      { type: 'text', text: 'Before.Value is 42. Not 24.', page_idx: 0, bbox: bottomBox },
      { type: 'text', text: '', page_idx: 1, bbox: topBox },
    ], middle_json: { pdf_info: [
      page(0, [textBlock('Before.')], [textBlock('Before.Value is 42. Not 24.')]),
      page(1, [continuation], [textBlock('', top, { lines_deleted: true })]),
    ] } });
    expect(artifact.blocks[1].text).toBe('Value is 42.\nNot 24.');
  });

  it.each(['missing-original', 'ambiguous-geometry', 'unrelated-owner', 'not-deleted'])('keeps uncertain empty blocks pending (%s)', variant => {
    const physical = textBlock('Continuation.', top);
    const middle = { pdf_info: [
      page(0, [textBlock('Before.')], [textBlock(variant === 'unrelated-owner' ? 'Unrelated.' : 'Before.Continuation.')]),
      page(1, variant === 'missing-original' ? [] : variant === 'ambiguous-geometry' ? [physical, physical] : [physical],
        [textBlock('', top, variant === 'not-deleted' ? {} : { lines_deleted: true })]),
    ] };
    const artifact = extractMinerUArtifact({ content_list: [
      { type: 'text', text: 'Before.Continuation.', page_idx: 0, bbox: bottomBox },
      { type: 'text', text: '', page_idx: 1, bbox: topBox },
    ], middle_json: middle });
    expect(artifact.blocks[1]).toMatchObject({ text: '', metadata: { reviewStatus: 'needs_review', diagnosticCodes: ['EMPTY_RECOGNITION'] } });
    expect(artifact.blocks[1].metadata!.recovery).toBeUndefined();
  });
});
