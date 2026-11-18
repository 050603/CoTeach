// @vitest-environment node
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { createHash } from 'node:crypto';
import { PDFDocument, PDFName, PDFString, StandardFonts, degrees } from 'pdf-lib';
import { groupTextbookPdfPages, parseTextbookPdf, validateTextbookPdf, type TextbookPdfCheckpoint, type TextbookPdfPageReport } from './pdf-parser';
import { parseWithMinerUCloud } from '@/lib/openmaic/pdf/mineru-cloud';
import { extractMinerUArtifact, extractMinerUResult } from '@/lib/openmaic/pdf/mineru-parser';
import { isTextbookBlockUsable } from './quality';

vi.mock('@/lib/openmaic/pdf/mineru-cloud', () => ({ parseWithMinerUCloud: vi.fn() }));

async function fixture(options: { scan?: boolean; mixed?: boolean; columns?: boolean; rotated?: boolean; blank?: boolean; noHeading?: boolean } = {}): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  pdf.setTitle('Parser test textbook');
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([600, 800]);
  if (!options.blank) {
    if (!options.noHeading) page.drawText('1 Introduction', { x: 50, y: 720, size: 20, font });
    page.drawText('The exact value is 42. Do not reverse this condition.', { x: 50, y: 680, size: 12, font });
    if (options.columns) {
      page.drawText('Left column', { x: 50, y: 640, size: 12, font }); page.drawText('Right column', { x: 370, y: 640, size: 12, font });
      page.drawText('Left second', { x: 50, y: 615, size: 12, font }); page.drawText('Right second', { x: 370, y: 615, size: 12, font });
    }
  }
  if (options.rotated) page.setRotation(degrees(90));
  if (options.scan || options.mixed) {
    const scan = pdf.addPage([600, 800]);
    const image = await pdf.embedPng(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j4WQAAAAASUVORK5CYII=', 'base64'));
    scan.drawImage(image, { x: 0, y: 0, width: 600, height: 800 });
    if (options.mixed) scan.drawText('OCR overlay text', { x: 50, y: 700, font });
    if (options.scan) pdf.removePage(0);
  }
  return Buffer.from(await pdf.save());
}

beforeEach(() => vi.clearAllMocks());

const sourceLine = (text: string, x: number, y: number, width = .26) => ({ text, fontSize: 12, bbox: { x, y, width, height: .02 } });
const sourcePage = (pageNumber: number, localBlocks: TextbookPdfPageReport['localBlocks']): TextbookPdfPageReport =>
  ({ pageNumber, localBlocks, printedPageLabel: null, width: 600, height: 800, rotation: 0, status: 'local', diagnostics: [] });
const sourceCheckpoint = (bytes: Buffer, pages: TextbookPdfPageReport[]): TextbookPdfCheckpoint =>
  ({ parserVersion: 'textbook-pdf-v1', sourceSha256: createHash('sha256').update(bytes).digest('hex'), pages, pageCount: pages.length, groups: [], title: '', author: '', bookmarks: [] });

describe('textbook PDF local validation and evidence', () => {
  it('maps traditional Chinese contents and continuation pages to their physical chapter and section anchors', async () => {
    const bytes = await fixture();
    const entries = (rows: [string, number, number][]) => rows.flatMap(([title, printedPage, indent], index) =>
      [sourceLine(title, indent, .2 + index * .04), sourceLine(String(printedPage), .83, .2 + index * .04, .025)]);
    const pages = [
      sourcePage(1, [sourceLine('目 錄', .45, .1), ...entries([['第一章 基礎', 2, .1], ['1.1 原理', 2, .2], ['1.2 方法', 3, .2]])]),
      sourcePage(2, entries([['第二章 應用', 4, .1], ['2.1 觀察', 4, .2], ['2.1.1 例子', 4, .3], ['參考資料', 5, .1]])),
      sourcePage(3, [sourceLine('第一章', .4, .1), sourceLine('基礎', .4, .13), sourceLine('1.1 原理', .1, .2)]),
      sourcePage(4, [sourceLine('1.2 方法', .1, .1), sourceLine('• 列表說明', .1, .14), sourceLine('方法的正文', .1, .25)]),
      sourcePage(5, [sourceLine('第二章 應用', .4, .1), sourceLine('2.1 觀察', .1, .15), sourceLine('2.1.1 例子', .1, .23)]),
      sourcePage(6, [sourceLine('參考資料', .1, .1)]),
    ];
    const document = await parseTextbookPdf(bytes, { checkpoint: sourceCheckpoint(bytes, pages) });
    expect(document.sections.map(section => [section.title, section.level])).toEqual([
      ['第一章 基礎', 1], ['1.1 原理', 2], ['1.2 方法', 2], ['第二章 應用', 1], ['2.1 觀察', 2], ['2.1.1 例子', 3], ['參考資料', 1],
    ]);
    const outlineSection = document.sections.find(section => section.title === '2.1.1 例子')!;
    expect(outlineSection.path).toBe('第二章 應用 / 2.1 觀察 / 2.1.1 例子');
    expect(document.blocks.filter(block => block.metadata.isDirectory).every(block => block.sectionKey === null)).toBe(true);
    expect(document.blocks.find(block => block.content === '• 列表說明')).toMatchObject({ type: 'PARAGRAPH' });
  });
  it('adopts aligned original wording and holds an incomplete table region for review', async () => {
    const bytes = await fixture();
    const page = sourcePage(1, [
      sourceLine('梁銶老師記錄温度為18度︒', .12, .18),
      sourceLine('1AB1 觀察', .12, .40), sourceLine('1AB2 記錄', .12, .44), sourceLine('1AB3 比較', .12, .48),
    ]);
    const checkpoint = sourceCheckpoint(bytes, [page]);
    const artifact = extractMinerUArtifact({ content_list: [
      { type: 'text', text: '梁銖老師記錄温度為19度。', page_idx: 0, bbox: [100, 170, 450, 230] },
      { type: 'table', table_body: '<table><tr><td>1AB1 觀察</td><td>1AB2 記錄</td></tr></table>', page_idx: 0, bbox: [100, 380, 800, 550] },
    ] });
    checkpoint.groups = [{ id: 'one-page', pages: [1], sourcePages: [1], artifact }];
    const document = await parseTextbookPdf(bytes, { checkpoint });
    expect(document.blocks[0]).toMatchObject({
      content: '梁銶老師記錄温度為18度。', metadata: { extractionMethod: 'PDF_TEXT', ocrText: '梁銖老師記錄温度為19度。', reviewStatus: 'accepted' },
    });
    expect(document.blocks[1]).toMatchObject({
      type: 'TABLE', metadata: { diagnosticCodes: ['PDF_TABLE_REFERENCE_CODE_MISMATCH'], missingReferenceCodes: ['1AB3'], reviewStatus: 'needs_review' },
    });
    expect(isTextbookBlockUsable(document.blocks[1].metadata)).toBe(false);
  });
  it('restores two diagram labels when OCR folds the right label into the left box', async () => {
    const bytes = await fixture();
    const checkpoint = sourceCheckpoint(bytes, [sourcePage(1, [
      sourceLine('整理和分析', .21, .30, .1),
      sourceLine('• 核對觀察結果', .44, .30, .22),
      sourceLine('另一區域無對應內容', .44, .45, .22),
    ])]);
    const artifact = extractMinerUArtifact({ content_list: [
      { type: 'text', text: '整理和分析- 核對觀察結果', page_idx: 0, bbox: [200, 300, 330, 342] },
      { type: 'text', text: '', page_idx: 0, bbox: [430, 298, 688, 328] },
      { type: 'text', text: '', page_idx: 0, bbox: [430, 446, 688, 474] },
    ] });
    checkpoint.groups = [{ id: 'one-page', pages: [1], sourcePages: [1], artifact }];
    const document = await parseTextbookPdf(bytes, { checkpoint });
    expect(document.blocks.map(block => [block.content, block.metadata.reviewStatus])).toEqual([
      ['整理和分析', 'accepted'], ['• 核對觀察結果', 'accepted'], ['', 'needs_review'],
    ]);
  });
  it('rejects disguised and damaged PDFs with explicit errors', async () => {
    await expect(validateTextbookPdf(Buffer.from('not pdf'))).rejects.toMatchObject({ code: 'INVALID_TEXTBOOK_PDF' });
    await expect(validateTextbookPdf(Buffer.from('%PDF-1.7 broken'))).rejects.toMatchObject({ code: 'INVALID_TEXTBOOK_PDF' });
  });
  it('rejects over 600 pages', async () => {
    const pdf = await PDFDocument.create(); for (let i = 0; i < 601; i++) pdf.addPage();
    await expect(validateTextbookPdf(Buffer.from(await pdf.save()))).rejects.toMatchObject({ code: 'TEXTBOOK_PDF_TOO_MANY_PAGES' });
  });
  it('extracts exact simple text with real page, position, and chapter ownership locally', async () => {
    const document = await parseTextbookPdf(await fixture());
    expect(document.pageCount).toBe(1);
    expect(document.waitingForConfiguration).toBe(false);
    const paragraph = document.blocks.find((block) => block.content.includes('42'))!;
    expect(paragraph.content).toContain('Do not reverse this condition.');
    expect(paragraph.metadata).toMatchObject({ pageNumber: 1, reviewStatus: 'accepted', extractionMethod: 'PDF_TEXT' });
    expect(paragraph.metadata.bbox).toMatchObject({ x: 50 / 600 });
    expect(paragraph.sectionKey).toBe(document.sections[0].key);
    expect(vi.mocked(parseWithMinerUCloud)).not.toHaveBeenCalled();
  });
  it('preserves Chinese, mixed language, numbers and negative conditions through a Unicode text layer', async () => {
    const pdf = await PDFDocument.create();
    const page = pdf.addPage([600, 800]);
    const text = '温度不得超过42°C，条件A不成立。';
    const entries = [...new Set([...text])].map((character) => {
      const hex = character.charCodeAt(0).toString(16).padStart(4, '0');
      return `<${hex}><${hex}>`;
    });
    const cmap = pdf.context.register(pdf.context.flateStream(`/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def /CMapName /TestUnicode def /CMapType 2 def 1 begincodespacerange <0000><FFFF> endcodespacerange ${entries.length} beginbfchar ${entries.join(' ')} endbfchar endcmap CMapName currentdict /CMap defineresource pop end end`));
    const descriptor = pdf.context.register(pdf.context.obj({ Type: 'FontDescriptor', FontName: 'STSong-Light', Flags: 6, FontBBox: [0, -200, 1000, 900], ItalicAngle: 0, Ascent: 900, Descent: -200, CapHeight: 700, StemV: 80 }));
    const descendant = pdf.context.register(pdf.context.obj({ Type: 'Font', Subtype: 'CIDFontType0', BaseFont: 'STSong-Light', DW: 1000, FontDescriptor: descriptor, CIDSystemInfo: { Registry: PDFString.of('Adobe'), Ordering: PDFString.of('GB1'), Supplement: 4 } }));
    const font = pdf.context.register(pdf.context.obj({ Type: 'Font', Subtype: 'Type0', BaseFont: 'STSong-Light', Encoding: 'Identity-H', DescendantFonts: [descendant], ToUnicode: cmap }));
    page.node.set(PDFName.of('Resources'), pdf.context.obj({ Font: { FChinese: font } }));
    const encoded = [...text].map((character) => character.charCodeAt(0).toString(16).padStart(4, '0')).join('');
    page.node.addContentStream(pdf.context.register(pdf.context.flateStream(`BT /FChinese 12 Tf 50 700 Td <${encoded}> Tj ET`)));
    const document = await parseTextbookPdf(Buffer.from(await pdf.save()));
    expect(document.blocks.map((block) => block.content).join('')).toBe(text);
    expect(document.blocks[0].metadata.reviewStatus).toBe('accepted');
  });
  it('assigns unheaded body text and scan placeholders to persistent front matter', async () => {
    const document = await parseTextbookPdf(await fixture({ noHeading: true }));
    expect(document.sections).toHaveLength(1);
    expect(document.sections[0]).toMatchObject({ kind: 'FRONT_MATTER', title: '未归类内容' });
    expect(document.blocks.every((block) => block.sectionKey === document.sections[0].key)).toBe(true);
    const scan = await parseTextbookPdf(await fixture({ scan: true }));
    expect(scan.blocks[0].sectionKey).toBe(scan.sections[0].key);
    expect(scan.blocks[0].key).toBe('pdf-page-1-block-0');
  });
  it('keeps scans and mixed pages pending while retaining usable local evidence', async () => {
    const document = await parseTextbookPdf(await fixture({ mixed: true }));
    expect(document.waitingForConfiguration).toBe(true);
    expect(document.blocks.some((block) => block.metadata.pageNumber === 1 && block.metadata.reviewStatus === 'accepted')).toBe(true);
    expect(document.blocks.find((block) => block.content === 'OCR overlay text')?.metadata.reviewStatus).toBe('needs_review');
    const scan = await parseTextbookPdf(await fixture({ scan: true }));
    expect(scan.blocks[0]).toMatchObject({ content: '', metadata: { reviewStatus: 'needs_review', originalPageRequired: true } });
  });
  it('routes multicolumn and rotated content for recognition and recognizes real blank pages', async () => {
    expect((await parseTextbookPdf(await fixture({ columns: true }))).pdfPages[0].diagnostics).toContain('MULTICOLUMN_OR_TABLE');
    expect((await parseTextbookPdf(await fixture({ rotated: true }))).pdfPages[0].diagnostics).toContain('ROTATED_CONTENT');
    await expect(parseTextbookPdf(await fixture({ blank: true }))).rejects.toMatchObject({ code: 'TEXTBOOK_PDF_EMPTY' });
  });
  it('preserves provider-identified page auxiliaries and indexes outside lesson evidence', async () => {
    vi.mocked(parseWithMinerUCloud).mockResolvedValue(extractMinerUResult({ content_list: [[
      { type: 'page_header', content: { page_header_content: [{ type: 'text', content: 'Running title' }] }, bbox: [100, 100, 800, 150] },
      { type: 'index', content: { list_items: [{ item_content: [{ type: 'text', content: 'Chapter reference 3' }] }] }, bbox: [100, 200, 800, 500] },
      { type: 'paragraph', content: { paragraph_content: [{ type: 'text', content: 'Actual body 42' }] }, bbox: [100, 600, 800, 800] },
    ]] }));
    const document = await parseTextbookPdf(await fixture({ scan: true }), { config: { providerId: 'mineru-cloud', apiKey: 'test' } });
    expect(document.blocks[0].metadata.isHeaderFooter).toBe(true);
    expect(document.blocks[1]).toMatchObject({ sectionKey: null, metadata: { isDirectory: true } });
    expect(document.blocks[2].metadata.isDirectory).toBe(false);
  });
  it('retains located but empty OCR blocks with the original-page marker required for review persistence', async () => {
    vi.mocked(parseWithMinerUCloud).mockResolvedValue(extractMinerUResult({ content_list: [
      { type: 'text', text: 'Available body 42', page_idx: 0, bbox: [100, 100, 800, 200] },
      { type: 'text', text: '', page_idx: 0, bbox: [100, 200, 800, 400] },
      { type: 'table', page_idx: 0, bbox: [100, 400, 800, 800] },
    ] }));
    const document = await parseTextbookPdf(await fixture({ scan: true }), { config: { providerId: 'mineru-cloud', apiKey: 'test' } });
    expect(document.blocks).toHaveLength(3);
    expect(document.blocks[0]).toMatchObject({ content: 'Available body 42', metadata: { reviewStatus: 'accepted' } });
    for (const block of document.blocks.slice(1)) expect(block).toMatchObject({ content: '', metadata: {
      sourceType: 'PDF', pageNumber: 1, reviewStatus: 'needs_review', originalPageRequired: true,
      diagnosticCodes: ['EMPTY_RECOGNITION'],
    } });
    expect(document.pdfPages[0].status).toBe('needs_review');
  });
  it('resolves flat provider levels into distinct numbered heading families', async () => {
    const titles = ['Synthetic book', '一、主题', '（一）方法', '1. 范围', '(1)条件', '（二）应用', '二、目标'];
    vi.mocked(parseWithMinerUCloud).mockResolvedValue(extractMinerUResult({ content_list: titles.map((text, index) => ({
      type: 'text', text, text_level: 2, page_idx: 0, bbox: [100, 100 + index * 70, 800, 140 + index * 70],
    })) }));
    const document = await parseTextbookPdf(await fixture({ scan: true }), { config: { providerId: 'mineru-cloud', apiKey: 'test' } });
    expect(document.sections.map(section => section.level)).toEqual([1, 2, 3, 4, 5, 3, 2]);
    expect(document.sections[3].parentKey).toBe(document.sections[2].key);
    expect(document.sections[5].parentKey).toBe(document.sections[1].key);
    expect(document.sections[6].parentKey).toBe(document.sections[0].key);
  });
  it('re-extracts a completed result using its saved external identity during a parser upgrade', async () => {
    const bytes = await fixture({ mixed: true });
    vi.mocked(parseWithMinerUCloud).mockImplementation(async (_config, _bytes, name, options) => {
      await options!.onCheckpoint!({ batchId: 'completed-original-task', fileName: name!, phase: 'done', resultUrl: 'https://example.test/adopted.zip' });
      return extractMinerUResult({ content_list: [{ type: 'text', text: 'Reliable physical page content', page_idx: 1, bbox: [100, 100, 800, 200] }] });
    });
    const first = await parseTextbookPdf(bytes, { config: { providerId: 'mineru-cloud', apiKey: 'test' } });
    const original = structuredClone(first.pdfCheckpoint);
    const refreshed = await parseTextbookPdf(bytes, { checkpoint: first.pdfCheckpoint, refreshStructuredResults: true, config: { providerId: 'mineru-cloud', apiKey: 'test' } });
    expect(parseWithMinerUCloud).toHaveBeenCalledTimes(2);
    expect(vi.mocked(parseWithMinerUCloud).mock.calls[1][3]!.checkpoint).toMatchObject({ batchId: 'completed-original-task', phase: 'done' });
    expect(refreshed.blocks.some(block => block.content === 'Reliable physical page content')).toBe(true);
    expect(first.pdfCheckpoint).toEqual(original);
  });
  it('forms bounded consecutive page groups with context and no duplicate owned pages', () => {
    const groups = groupTextbookPdfPages(Array.from({ length: 45 }, (_, index) => index + 2), 50);
    expect(groups.every((group) => group.sourcePages.length <= 20)).toBe(true);
    expect(groups.flatMap((group) => group.pages)).toEqual(Array.from({ length: 45 }, (_, index) => index + 2));
    expect(groups[0].sourcePages[0]).toBe(1);
    expect(groups[1].sourcePages[0]).toBe(groups[0].pages.at(-1));
  });
  it('imports only owned pages, persists remote progress, and reuses completed groups', async () => {
    const bytes = await fixture({ mixed: true });
    const onCheckpoint = vi.fn();
    vi.mocked(parseWithMinerUCloud).mockImplementation(async (_config, _bytes, name, options) => {
      await options!.onCheckpoint!({ batchId: 'batch-test', fileName: name!, phase: 'uploaded' });
      return extractMinerUResult({ content_list: [
        { type: 'text', text: 'Context must not be imported again', page_idx: 0, bbox: [50, 50, 500, 100] },
        { type: 'text', text: 'Recognized exact value 42', page_idx: 1, bbox: [50, 100, 700, 200] },
      ] });
    });
    const config = { providerId: 'mineru-cloud', apiKey: 'test' } as const;
    const first = await parseTextbookPdf(bytes, { config, onCheckpoint });
    expect(first.blocks.filter((block) => block.content === 'Recognized exact value 42')).toHaveLength(1);
    expect(first.blocks.some((block) => block.content === 'Context must not be imported again')).toBe(false);
    expect(first.blocks.find((block) => block.content === 'Recognized exact value 42')!.metadata.pageNumber).toBe(2);
    expect(first.pdfCheckpoint.groups[0].external?.batchId).toBe('batch-test');
    expect(onCheckpoint.mock.calls.map(([, change]) => change)).toEqual([undefined, { groupIndex: 0 }, { groupIndex: 0 }, 'pages']);
    onCheckpoint.mockClear();
    await parseTextbookPdf(bytes, { checkpoint: first.pdfCheckpoint, config, onCheckpoint });
    expect(vi.mocked(parseWithMinerUCloud)).toHaveBeenCalledTimes(1);
    expect(onCheckpoint.mock.calls.map(([, change]) => change)).toEqual(['pages']);
  });
  it('propagates database checkpoint failures without recording them as OCR failures', async () => {
    const bytes = await fixture({ scan: true });
    const unavailable = new Error('checkpoint unavailable');
    const onCheckpoint = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(unavailable);
    vi.mocked(parseWithMinerUCloud).mockImplementation(async (_config, _bytes, name, options) => {
      await options!.onCheckpoint!({ batchId: 'uploaded', fileName: name!, phase: 'uploaded' });
      return extractMinerUResult({ content_list: [] });
    });
    await expect(parseTextbookPdf(bytes, { config: { providerId: 'mineru-cloud', apiKey: 'test' }, onCheckpoint })).rejects.toBe(unavailable);
    expect(onCheckpoint).toHaveBeenCalledTimes(2);
  });
  it('retains tables, formulas, illustration captions and actual normalized geometry in textbook blocks', async () => {
    vi.mocked(parseWithMinerUCloud).mockResolvedValueOnce(extractMinerUResult({
      images: { 'figure.png': 'data:image/png;base64,YQ==' }, content_list: [
        { type: 'table', table_body: '<table><tr><td>42</td><td>condition</td></tr></table>', table_caption: ['Table 1'], page_idx: 0, bbox: [10, 100, 900, 300] },
        { type: 'equation', text: 'x=42', page_idx: 0, bbox: [10, 350, 900, 400] },
        { type: 'image', img_path: 'images/figure.png', image_caption: ['Figure 1. Original caption'], page_idx: 0, bbox: [10, 500, 900, 800] },
      ],
    }));
    const document = await parseTextbookPdf(await fixture({ scan: true }), { config: { providerId: 'mineru-cloud', apiKey: 'test' } });
    expect(document.blocks.map((block) => block.type)).toEqual(['TABLE', 'FORMULA', 'IMAGE']);
    expect(document.blocks[0].metadata.data).toEqual([['42', 'condition']]);
    expect(document.blocks[0].metadata.tableHtml).toContain('<td>42</td>');
    expect(document.blocks[1].content).toBe('x=42');
    expect(document.figures[0]).toMatchObject({ caption: 'Figure 1. Original caption', metadata: { pageNumber: 1, bbox: { x: 0.01, y: 0.5 } } });
    expect(document.figures[0].sourceBlockKey).toBe(document.blocks[2].key);
  });
  it('explicit page re-recognition preserves all other completed page results', async () => {
    const pdf = await PDFDocument.create();
    const image = await pdf.embedPng(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j4WQAAAAASUVORK5CYII=', 'base64'));
    for (let i = 0; i < 3; i++) pdf.addPage([600, 800]).drawImage(image, { x: 0, y: 0, width: 600, height: 800 });
    const bytes = Buffer.from(await pdf.save());
    vi.mocked(parseWithMinerUCloud).mockResolvedValueOnce(extractMinerUResult({ content_list: [0, 1, 2].map((page_idx) => ({ type: 'text', text: `Original page ${page_idx + 1}`, page_idx, bbox: [10, 100, 900, 300] })) }));
    const original = await parseTextbookPdf(bytes, { config: { providerId: 'mineru-cloud', apiKey: 'test' } });
    vi.mocked(parseWithMinerUCloud).mockResolvedValueOnce(extractMinerUResult({ content_list: [{ type: 'text', text: 'Improved selected page', page_idx: 1, bbox: [10, 100, 900, 300] }] }));
    const updated = await parseTextbookPdf(bytes, { config: { providerId: 'mineru-cloud', apiKey: 'test' }, checkpoint: original.pdfCheckpoint, forceOcrPages: [2] });
    expect(updated.blocks.map((block) => block.content)).toEqual(['Original page 1', 'Improved selected page', 'Original page 3']);
    expect(updated.blocks[0].key).toBe(original.blocks[0].key);
    expect(updated.blocks[2].key).toBe(original.blocks[2].key);
  });
  it('rejects stale source checkpoints and obeys lease cancellation', async () => {
    const first = await parseTextbookPdf(await fixture({ scan: true }));
    await expect(parseTextbookPdf(await fixture(), { checkpoint: first.pdfCheckpoint })).rejects.toMatchObject({ code: 'TEXTBOOK_PDF_CHECKPOINT_CONFLICT' });
    const abort = new AbortController(); abort.abort(new Error('lease lost'));
    await expect(parseTextbookPdf(await fixture(), { signal: abort.signal })).rejects.toThrow('lease lost');
  });
  it('retains remote technical failures as diagnostics and marks those pages unusable', async () => {
    vi.mocked(parseWithMinerUCloud).mockRejectedValue(new Error('HTTP 503'));
    const document = await parseTextbookPdf(await fixture({ mixed: true }), { config: { providerId: 'mineru-cloud', apiKey: 'test' } });
    expect(document.pdfCheckpoint.groups[0].error).toContain('HTTP 503');
    expect(document.pdfPages[1].status).toBe('needs_review');
    expect(document.blocks.find((block) => block.content === 'OCR overlay text')!.metadata.reviewStatus).toBe('needs_review');
  });
});
