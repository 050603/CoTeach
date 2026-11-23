import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveVisualTargetGeometry } from './visual-target';

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

// jsdom has no text layout. Give each fixture glyph a width of ten pixels so
// wrong cells, occurrences and character offsets produce different geometry.
function mockTextLayout(entries: Array<[Node, number, number]>) {
  const positions = new Map(entries.map(([node, left, top]) => [node, { left, top }]));
  const createRange = document.createRange.bind(document);
  vi.spyOn(document, 'createRange').mockImplementation(() => {
    const range = createRange();
    Object.defineProperty(range, 'getBoundingClientRect', {
      value() {
        const start = positions.get(range.startContainer);
        const end = positions.get(range.endContainer);
        if (!start || !end) throw new Error('Unexpected text node in quote layout');
        const left = start.left + range.startOffset * 10;
        const right = end.left + range.endOffset * 10;
        return rect(left, start.top, right - left, 25);
      },
    });
    return range;
  });
}

describe('shared visual target resolver app contract', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('resolves a table cell through the unified data attributes', () => {
    document.body.innerHTML = `
      <section id="canvas">
        <div data-slide-element-id="table"><div class="element-content">
          <table><tbody><tr><td data-slide-cell-id="primary">小学内容</td></tr></tbody></table>
        </div></div>
      </section>`;
    const root = document.querySelector<HTMLElement>('#canvas')!;
    const cell = root.querySelector<HTMLElement>('[data-slide-cell-id="primary"]')!;
    vi.spyOn(root, 'getBoundingClientRect').mockReturnValue(rect(20, 30, 1000, 500));
    vi.spyOn(cell, 'getBoundingClientRect').mockReturnValue(rect(120, 80, 240, 50));

    expect(
      resolveVisualTargetGeometry(root, { elementId: 'table', selector: { cellId: 'primary' } }),
    ).toEqual({ x: 10, y: 10, w: 24, h: 10, centerX: 22, centerY: 15 });
  });

  it('does not widen stale cell or quote selectors to the whole element', () => {
    document.body.innerHTML = `
      <section id="canvas">
        <div data-slide-element-id="table"><div class="element-content">整张表</div></div>
      </section>`;
    const root = document.querySelector<HTMLElement>('#canvas')!;
    const content = root.querySelector<HTMLElement>('.element-content')!;
    vi.spyOn(root, 'getBoundingClientRect').mockReturnValue(rect(0, 0, 1000, 500));
    vi.spyOn(content, 'getBoundingClientRect').mockReturnValue(rect(10, 20, 500, 300));

    expect(
      resolveVisualTargetGeometry(root, {
        elementId: 'table',
        selector: { cellId: 'covered-merged-cell' },
      }),
    ).toBeNull();
    expect(
      resolveVisualTargetGeometry(root, {
        elementId: 'table',
        selector: { quote: '不存在' },
      }),
    ).toBeNull();
  });

  it('scopes a quote to its selected table cell', () => {
    document.body.innerHTML = `
      <section id="canvas">
        <div data-slide-element-id="table"><div class="element-content"><table><tbody><tr>
          <td data-slide-cell-id="other">PBL 在另一个单元格</td>
          <td data-slide-cell-id="lesson">先讲 <span>P</span>BL，再讲 PBL</td>
        </tr></tbody></table></div></div>
      </section>`;
    const root = document.querySelector<HTMLElement>('#canvas')!;
    vi.spyOn(root, 'getBoundingClientRect').mockReturnValue(rect(0, 0, 1000, 500));
    const firstLetter = root.querySelector('[data-slide-cell-id="lesson"] span')!;
    mockTextLayout([
      [root.querySelector('[data-slide-cell-id="other"]')!.firstChild!, 50, 100],
      [firstLetter.firstChild!, 400, 100],
      [firstLetter.nextSibling!, 410, 100],
    ]);

    expect(
      resolveVisualTargetGeometry(root, {
        elementId: 'table',
        selector: { cellId: 'lesson', quote: 'PBL', occurrence: 0 },
      }),
    ).toEqual({ x: 40, y: 20, w: 3, h: 5, centerX: 41.5, centerY: 22.5 });
    expect(
      resolveVisualTargetGeometry(root, {
        elementId: 'table',
        selector: { cellId: 'lesson', quote: '另一个单元格' },
      }),
    ).toBeNull();
  });

  it('finds zero-based repeated quotes across rich-text nodes', () => {
    document.body.innerHTML = `
      <section id="canvas">
        <div data-slide-element-id="copy"><div class="element-content">
          <p><span>P</span><strong>BL</strong> 是项目式学习，</p><p><em>PBL</em> 面向真实问题。</p>
        </div></div>
      </section>`;
    const root = document.querySelector<HTMLElement>('#canvas')!;
    vi.spyOn(root, 'getBoundingClientRect').mockReturnValue(rect(10, 20, 1000, 500));
    mockTextLayout([
      [root.querySelector('span')!.firstChild!, 310, 145],
      [root.querySelector('strong')!.firstChild!, 320, 145],
      [root.querySelector('em')!.firstChild!, 210, 245],
    ]);

    expect(
      resolveVisualTargetGeometry(root, {
        elementId: 'copy',
        selector: { quote: 'PBL', occurrence: 0 },
      }),
    ).toEqual({ x: 30, y: 25, w: 3, h: 5, centerX: 31.5, centerY: 27.5 });
    expect(
      resolveVisualTargetGeometry(root, {
        elementId: 'copy',
        selector: { quote: 'PBL', occurrence: 1 },
      }),
    ).toEqual({ x: 20, y: 45, w: 3, h: 5, centerX: 21.5, centerY: 47.5 });
    expect(
      resolveVisualTargetGeometry(root, {
        elementId: 'copy',
        selector: { quote: 'PBL', occurrence: 2 },
      }),
    ).toBeNull();
  });

  it('isolates duplicate element ids to the explicitly supplied root', () => {
    document.body.innerHTML = `
      <section id="first"><div data-slide-element-id="shared"><div class="element-content">一</div></div></section>
      <section id="second"><div data-slide-element-id="shared"><div class="element-content">二</div></div></section>`;
    const first = document.querySelector<HTMLElement>('#first')!;
    const second = document.querySelector<HTMLElement>('#second')!;
    const firstContent = first.querySelector<HTMLElement>('.element-content')!;
    const secondContent = second.querySelector<HTMLElement>('.element-content')!;
    vi.spyOn(first, 'getBoundingClientRect').mockReturnValue(rect(0, 0, 1000, 500));
    vi.spyOn(second, 'getBoundingClientRect').mockReturnValue(rect(100, 100, 1000, 500));
    vi.spyOn(firstContent, 'getBoundingClientRect').mockReturnValue(rect(10, 20, 30, 40));
    vi.spyOn(secondContent, 'getBoundingClientRect').mockReturnValue(rect(200, 200, 100, 50));

    expect(resolveVisualTargetGeometry(second, { elementId: 'shared' })).toEqual({
      x: 10,
      y: 20,
      w: 10,
      h: 10,
      centerX: 15,
      centerY: 25,
    });
  });
});
