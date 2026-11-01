import { describe, expect, it } from 'vitest';
import { resolvePdfHeadingHierarchy, type PdfHeadingCandidate } from './pdf-heading-hierarchy';

const heading = (key: string, text: string, position: number, extra: Partial<PdfHeadingCandidate> = {}): PdfHeadingCandidate => ({ key, text, position, isHeading: true, providerLevel: 1, ...extra });
const levels = (items: PdfHeadingCandidate[]) => resolvePdfHeadingHierarchy(items).map(item => item.level);

describe('PDF heading hierarchy from source evidence', () => {
  it('recovers nested Chinese and Arabic numbering when the provider gives every heading the same depth', () => {
    const candidates = [
      heading('doc', '合成实验手册', 0, { isDocumentTitle: true }),
      heading('a', '一、基本结构', 1), heading('a1', '（一）部件', 2), heading('a11', '1. 接口', 3),
      heading('a111', '（1）输入端', 4), heading('a112', '（2）输出端', 5),
      heading('a12', '2. 约束', 6), heading('a2', '（二）组合方式', 7), heading('b', '二、实验方法', 8),
    ];
    const result = resolvePdfHeadingHierarchy(candidates);
    expect(result.map(item => item.level)).toEqual([1, 2, 3, 4, 5, 5, 4, 3, 2]);
    expect(result.map(item => item.parentKey)).toEqual([null, 'doc', 'a', 'a1', 'a11', 'a11', 'a1', 'a', 'doc']);
    expect(result[3].source).toBe('numbering');
    expect(result[3].diagnostics).toContain('PROVIDER_LEVEL_OVERRIDDEN');
  });
  it('learns enumeration depth within the active scope rather than assigning a fixed level per punctuation', () => {
    expect(levels([heading('a', '1. Top', 0), heading('b', '（一）Local child', 1), heading('c', '（二）Local peer', 2), heading('d', '2. Next top', 3)])).toEqual([1, 2, 2, 1]);
    expect(levels([heading('doc', 'Synthetic manual', 0, { isDocumentTitle: true }), heading('chapter', '第一章 基础', 1), heading('a', '1. Local child', 2)])).toEqual([1, 2, 3]);
    expect(levels([heading('a', '1. Standalone chapter', 0)])).toEqual([1]);
  });
  it('restarts numbered children under the next parent without reusing the previous parent', () => {
    const result = resolvePdfHeadingHierarchy([
      heading('a', '一、结构', 0), heading('b', '（一）形式', 1), heading('c', '1. 分析', 2),
      heading('d', '（二）实例', 3), heading('e', '1. 观察', 4), heading('f', '2. 对比', 5),
    ]);
    expect(result.map(item => item.level)).toEqual([1, 2, 3, 2, 3, 3]);
    expect(result[4].parentKey).toBe('d');
    expect(result[5].parentKey).toBe('d');
  });
  it('recovers a missed short peer heading without promoting long numbered prose or body lists', () => {
    const box = { x: 0.18, y: 0.2, width: 0.4, height: 0.025 };
    const candidates: PdfHeadingCandidate[] = [
      heading('root', '一、合成主题', 0, { fontSize: 18 }),
      { key: 'missed', text: '（一）第一个主题', position: 1, blockType: 'PARAGRAPH', fontSize: 16, bbox: box },
      { key: 'body-list', text: '（1）按下按钮。记录结果，然后继续操作。', position: 2, blockType: 'PARAGRAPH', fontSize: 12, bodyFontSize: 12, bbox: { ...box, height: 0.12 } },
      { key: 'short-body-list', text: '1. 记录读数', position: 3, blockType: 'LIST_ITEM', fontSize: 12, bodyFontSize: 12 },
      heading('peer', '（二）第二个主题', 4, { fontSize: 16, bbox: box }),
      { key: 'unconfirmed', text: '（1）一个较短的操作步骤', position: 5, blockType: 'PARAGRAPH', fontSize: 12, bodyFontSize: 12 },
    ];
    const result = resolvePdfHeadingHierarchy(candidates);
    expect(result.map(item => item.isHeading)).toEqual([true, true, false, false, true, false]);
    expect(result[1]).toMatchObject({ level: 2, parentKey: 'root', source: 'numbering' });
    expect(result[4]).toMatchObject({ level: 2, parentKey: 'root' });
  });
  it('propagates a confirmed caption heading chain across long tables without promoting numbered body lists', () => {
    const box = { x: 0.19, y: 0.15, width: 0.35, height: 0.022 };
    const caption = (key: string, text: string, position: number): PdfHeadingCandidate => ({ key, text, position, blockType: 'CAPTION', isSourceCaption: true, fontSize: 16, bbox: box });
    const result = resolvePdfHeadingHierarchy([
      heading('root', '一、合成要求', 0),
      heading('first', '（一）初级任务', 59, { fontSize: 16, bbox: box }),
      caption('second', '（二）中级任务', 68),
      { key: 'body', text: '（三）记录参数', position: 72, blockType: 'PARAGRAPH', fontSize: 12, bodyFontSize: 12, bbox: { ...box, x: 0.3 } },
      caption('third', '（三）高级任务', 79),
      { key: 'list', text: '（四）输入参数', position: 85, blockType: 'LIST_ITEM', fontSize: 16, bbox: box },
      caption('fourth', '（四）扩展任务', 192),
      caption('fifth', '（五）综合任务', 306),
      { key: 'ordinary-caption', text: '（六）普通图片说明', position: 350, blockType: 'CAPTION', fontSize: 16, bbox: box },
      heading('next-root', '二、其他要求', 400),
      caption('different-scope', '（六）不能沿用上章编号', 450),
    ]);
    expect(result.filter(item => item.isHeading).map(item => item.key)).toEqual(['root', 'first', 'second', 'third', 'fourth', 'fifth', 'next-root']);
    for (const key of ['second', 'third', 'fourth', 'fifth']) expect(result.find(item => item.key === key)).toMatchObject({ level: 2, parentKey: 'root', source: 'numbering' });
  });
  it('resolves dotted hierarchy and keeps a missing numbered parent absent instead of attaching to a different chapter', () => {
    const result = resolvePdfHeadingHierarchy([
      heading('one', '1. Scope', 0), heading('one-one', '1.1 First section', 1), heading('one-deep', '1.1.1 Deep topic', 2),
      heading('missing-two', '2.1 New section', 3), heading('two-deep', '2.1.1 Detail', 4),
    ]);
    expect(result.map(item => item.level)).toEqual([1, 2, 3, 2, 3]);
    expect(result[3]).toMatchObject({ parentKey: null, diagnostics: expect.arrayContaining(['MISSING_NUMBERED_ANCESTOR']) });
    expect(result[4].parentKey).toBe('missing-two');
  });
  it('preserves bookmark authority and explicit teacher hierarchy or body decisions', () => {
    const result = resolvePdfHeadingHierarchy([
      heading('root', 'Synthetic book', 0, { isDocumentTitle: true }),
      heading('bookmark', '（一）Outline anchor', 1, { bookmarkLevel: 4 }),
      heading('manual', '2. Teacher level', 2, { manual: { isHeading: true, level: 6, parentKey: 'bookmark' } }),
      heading('body', '3. Teacher body', 3, { manual: { isHeading: false } }),
      heading('corrected', '4. Saved corrected level', 4, { reviewStatus: 'corrected', providerLevel: 5 }),
    ]);
    expect(result[1]).toMatchObject({ level: 4, source: 'bookmark' });
    expect(result[2]).toMatchObject({ level: 6, parentKey: 'bookmark', source: 'manual' });
    expect(result[3]).toMatchObject({ isHeading: false, source: 'manual' });
    expect(result[4]).toMatchObject({ level: 5, source: 'manual' });
  });
  it('uses typography for unnumbered headings and preserves real provider hierarchy when no numbering exists', () => {
    expect(levels([
      heading('root', 'Overview', 0, { providerLevel: undefined, fontSize: 24 }),
      heading('child', 'Background', 1, { providerLevel: undefined, fontSize: 18 }),
      heading('peer', 'Methods', 2, { providerLevel: undefined, fontSize: 18 }),
      heading('next', 'Results', 3, { providerLevel: undefined, fontSize: 24 }),
    ])).toEqual([1, 2, 2, 1]);
    expect(levels([
      heading('root', 'Overview', 0), heading('child', 'Background', 1, { providerLevel: 2 }),
      heading('peer', 'Methods', 2, { providerLevel: 2 }), heading('next', 'Results', 3),
    ])).toEqual([1, 2, 2, 1]);
  });
  it('keeps repeated local labels below their numbered scope and excludes headers, directories and uncertain text', () => {
    const result = resolvePdfHeadingHierarchy([
      heading('a', '一、实验', 0), heading('a1', '（一）前期', 1), heading('label1', '【操作建议】', 2),
      heading('a2', '（二）后期', 3), heading('label2', '【操作建议】', 4),
      heading('header', '2. Running header', 5, { isHeaderFooter: true }),
      heading('toc', '3. Directory', 6, { isDirectory: true }),
      heading('uncertain', '4. Uncertain source', 7, { reviewStatus: 'needs_review' }),
    ]);
    expect(result.slice(0, 5).map(item => item.level)).toEqual([1, 2, 3, 2, 3]);
    expect(result[2].parentKey).toBe('a1'); expect(result[4].parentKey).toBe('a2');
    expect(result.slice(5).every(item => !item.isHeading)).toBe(true);
  });
  it('does not mutate source evidence or require consecutive input array order', () => {
    const candidates = [heading('b', '（一）Child', 2), heading('a', '一、Root', 1)];
    const before = structuredClone(candidates);
    expect(resolvePdfHeadingHierarchy(candidates).map(item => item.key)).toEqual(['a', 'b']);
    expect(candidates).toEqual(before);
  });
});
