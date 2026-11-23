// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  resolveVisualTarget,
  resolveVisualTargetGeometry,
  padSpotlightGeometry,
  visualTargetKey,
} from '../src/utils/visualTarget';

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    x: left,
    y: top,
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    toJSON: () => ({}),
  } as DOMRect;
}

function setRect(element: Element, value: DOMRect): void {
  vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(value);
}

const originalRangeRect = Object.getOwnPropertyDescriptor(Range.prototype, 'getBoundingClientRect');
const originalRangeRects = Object.getOwnPropertyDescriptor(Range.prototype, 'getClientRects');

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
  for (const [key, descriptor] of [
    ['getBoundingClientRect', originalRangeRect], ['getClientRects', originalRangeRects],
  ] as const) {
    if (descriptor) Object.defineProperty(Range.prototype, key, descriptor);
    else Reflect.deleteProperty(Range.prototype, key);
  }
});

describe('resolveVisualTargetGeometry', () => {
  it.each([0.5, 1, 2])('locates an image region inside the displayed cropped viewport at scale %s', (scale) => {
    document.body.innerHTML = `<div id="canvas"><div data-slide-element-id="figure" data-slide-element-type="image">
      <div class="element-content"><div data-slide-image-viewport><img src="/cropped.png" /></div></div></div>
      <div data-slide-element-id="caption" data-slide-element-type="text"><div class="element-content">图下文字</div></div></div>`;
    const root = document.querySelector<HTMLElement>('#canvas')!;
    const viewport = root.querySelector<HTMLElement>('[data-slide-image-viewport]')!;
    const image = viewport.querySelector('img')!;
    setRect(root, rect(100, 50, 1000 * scale, 500 * scale));
    setRect(viewport, rect(100 + 200 * scale, 50 + 100 * scale, 400 * scale, 200 * scale));
    // Cropping leaves source pixels outside the visible viewport. They do not
    // participate in the normalized region's coordinate system.
    setRect(image, rect(100, 50, 800 * scale, 400 * scale));
    const selector = { imageRegion: { x: 0.25, y: 0.5, width: 0.1, height: 0.2 } };
    expect(resolveVisualTargetGeometry(root, { elementId: 'figure', selector })).toEqual({
      x: 30, y: 40, w: 4, h: 8, centerX: 32, centerY: 44,
    });
    expect(resolveVisualTargetGeometry(root, { elementId: 'figure' })).toMatchObject({ x: 20, y: 20, w: 40, h: 40 });
    expect(resolveVisualTarget(root, { elementId: 'figure', selector })?.observeElements).toEqual([viewport]);
    expect(resolveVisualTargetGeometry(root, { elementId: 'caption', selector })).toBeNull();
    expect(resolveVisualTargetGeometry(root, { elementId: 'figure', selector: {
      imageRegion: { x: 0.9, y: 0, width: 0.2, height: 0.1 },
    } })).toBeNull();
    const other = { imageRegion: { ...selector.imageRegion, x: 0.6 } };
    expect(visualTargetKey({ elementId: 'figure', selector })).not.toBe(visualTargetKey({ elementId: 'figure', selector: other }));
  });

  it('resolves an element only within the supplied canvas root', () => {
    document.body.innerHTML = `
      <div id="other"><div data-slide-element-id="shared"><div class="element-content"></div></div></div>
      <div id="canvas"><div data-slide-element-id="shared"><div class="element-content"></div></div></div>
    `;
    const root = document.querySelector<HTMLElement>('#canvas')!;
    const target = root.querySelector<HTMLElement>('.element-content')!;
    setRect(root, rect(100, 50, 800, 450));
    setRect(target, rect(300, 140, 200, 90));

    expect(resolveVisualTargetGeometry(root, { elementId: 'shared' })).toEqual({
      x: 25,
      y: 20,
      w: 25,
      h: 20,
      centerX: 37.5,
      centerY: 30,
    });
  });

  it('targets the requested table cell and never falls back when it is missing', () => {
    document.body.innerHTML = `
      <div id="canvas">
        <div data-slide-element-id="table"><div class="element-content">
          <table><tbody><tr><td data-slide-cell-id="primary">Primary</td></tr></tbody></table>
        </div></div>
      </div>
    `;
    const root = document.querySelector<HTMLElement>('#canvas')!;
    const cell = root.querySelector<HTMLElement>('[data-slide-cell-id="primary"]')!;
    setRect(root, rect(0, 0, 1000, 500));
    setRect(cell, rect(250, 100, 300, 80));

    expect(resolveVisualTargetGeometry(root, {
      elementId: 'table',
      selector: { cellId: 'primary' },
    })).toMatchObject({ x: 25, y: 20, w: 30, h: 16 });
    expect(resolveVisualTargetGeometry(root, {
      elementId: 'table',
      selector: { cellId: 'stale-cell' },
    })).toBeNull();
    expect(resolveVisualTarget(root, {
      elementId: 'table',
      selector: { cellId: 'primary' },
    })).toMatchObject({
      rect: { left: 250, top: 100, width: 300, height: 80 },
      observeElement: cell,
    });
  });

  it('targets a complete table row and never expands a stale row selector', () => {
    document.body.innerHTML = `
      <div id="canvas">
        <div data-slide-element-id="table"><div class="element-content">
          <table><tbody>
            <tr data-slide-row-index="0"><td>Header</td></tr>
            <tr data-slide-row-index="1"><td>Concept</td><td>Explanation</td></tr>
          </tbody></table>
        </div></div>
      </div>
    `;
    const root = document.querySelector<HTMLElement>('#canvas')!;
    const row = root.querySelector<HTMLElement>('[data-slide-row-index="1"]')!;
    setRect(root, rect(0, 0, 1000, 500));
    setRect(row, rect(80, 160, 840, 55));

    expect(resolveVisualTargetGeometry(root, {
      elementId: 'table',
      selector: { rowIndex: 1 },
    })).toMatchObject({ x: 8, y: 32, w: 84, h: 11 });
    expect(resolveVisualTarget(root, {
      elementId: 'table',
      selector: { rowIndex: 9 },
    })).toBeNull();
  });

  it('resolves a quote inside its cell before measuring the text range', () => {
    document.body.innerHTML = `
      <div id="canvas"><div data-slide-element-id="table"><div class="element-content">
        <table><tbody><tr>
          <td data-slide-cell-id="other">PBL outside</td>
          <td data-slide-cell-id="lesson">先讲 <span>P</span>BL，再讲 PBL</td>
        </tr></tbody></table>
      </div></div></div>
    `;
    const root = document.querySelector<HTMLElement>('#canvas')!;
    const cell = root.querySelector<HTMLElement>('[data-slide-cell-id="lesson"]')!;
    setRect(root, rect(0, 0, 1000, 500));
    Object.defineProperty(Range.prototype, 'getBoundingClientRect', {
      configurable: true,
      value: () => rect(420, 130, 48, 24),
    });

    const resolved = resolveVisualTarget(root, {
      elementId: 'table',
      selector: { cellId: 'lesson', quote: 'PBL', occurrence: 1 },
    });
    expect(resolved).toMatchObject({
      rect: { left: 420, top: 130, width: 48, height: 24 },
      observeElement: cell,
    });
    expect(resolveVisualTargetGeometry(root, {
      elementId: 'table',
      selector: { cellId: 'lesson', quote: 'PBL', occurrence: 1 },
    })).toMatchObject({ x: 42, y: 26, w: 4.8, h: 4.8 });
    expect(resolveVisualTarget(root, {
      elementId: 'table',
      selector: { cellId: 'lesson', quote: 'outside' },
    })).toBeNull();
  });

  it('selects a zero-based repeated quote across rich-text nodes', () => {
    document.body.innerHTML = `
      <div id="canvas"><div data-slide-element-id="text"><div class="element-content">
        first P<span>B</span>L, second <strong>PBL</strong>
      </div></div></div>
    `;
    const root = document.querySelector<HTMLElement>('#canvas')!;
    setRect(root, rect(0, 0, 1000, 500));
    let selected = '';
    let selectedParent = '';
    Object.defineProperty(Range.prototype, 'getBoundingClientRect', {
      configurable: true,
      value(this: Range) {
        selected = this.toString();
        selectedParent = this.startContainer.parentElement?.tagName ?? '';
        return rect(600, 200, 60, 20);
      },
    });

    expect(resolveVisualTargetGeometry(root, {
      elementId: 'text',
      selector: { quote: 'PBL', occurrence: 1 },
    })).toMatchObject({ x: 60, y: 40, w: 6, h: 4 });
    expect(selected).toBe('PBL');
    expect(selectedParent).toBe('STRONG');
    expect(resolveVisualTargetGeometry(root, {
      elementId: 'text',
      selector: { quote: 'PBL', occurrence: 2 },
    })).toBeNull();
  });

  it('measures multiline code quotes across paragraphs and nonbreaking indentation', () => {
    document.body.innerHTML = '<div id="canvas"><div data-slide-element-id="code"><div class="element-content">'
      + '<p><strong>train</strong> = [</p><p>&nbsp;&nbsp;1]</p></div></div></div>';
    const root = document.querySelector<HTMLElement>('#canvas')!;
    const bounds = (range: Range) => {
      switch (range.toString()) {
        case 'train': return rect(10, 20, 50, 16);
        case ' = [': return rect(60, 20, 30, 16);
        case '\u00a0\u00a01]': return rect(10, 42, 36, 16);
        default: throw new Error('Unexpected code range');
      }
    };
    Object.defineProperties(Range.prototype, {
      getBoundingClientRect: { configurable: true, value(this: Range) { return bounds(this); } },
      getClientRects: { configurable: true, value(this: Range) { return [bounds(this)]; } },
    });
    const target = { elementId: 'code', selector: { quote: 'train = [\n  1]' } };
    expect(resolveVisualTarget(root, target)?.textRects).toMatchObject([
      { left: 10, top: 20, width: 80, height: 16 },
      { left: 10, top: 42, width: 36, height: 16 },
    ]);
    expect(resolveVisualTarget(root, { ...target, selector: { quote: 'train = [\n  2]' } })).toBeNull();
  });

  it('uses the rendered formula bounds inside an oversized left-aligned formula slot', () => {
    document.body.innerHTML = '<div id="canvas"><div data-slide-element-id="formula" data-slide-element-type="latex">'
      + '<div class="element-content"><span class="katex-html">π</span></div></div></div>';
    const root = document.querySelector<HTMLElement>('#canvas')!;
    setRect(root.querySelector('.element-content')!, rect(100, 80, 180, 32));
    setRect(root.querySelector('.katex-html')!, rect(100, 86, 14, 20));
    expect(resolveVisualTarget(root, { elementId: 'formula' })?.rect).toMatchObject({
      left: 100, top: 86, width: 14, height: 20,
    });
  });

  it('places a quote laser inside its first rendered line fragment', () => {
    document.body.innerHTML = `
      <div id="canvas"><div data-slide-element-id="text"><div class="element-content">
        <span>第一行关键词跨到第二行</span>
      </div></div></div>
    `;
    const root = document.querySelector<HTMLElement>('#canvas')!;
    setRect(root, rect(100, 50, 1000, 500));
    Object.defineProperties(Range.prototype, {
      getBoundingClientRect: {
        configurable: true,
        value: () => rect(300, 150, 500, 80),
      },
      getClientRects: {
        configurable: true,
        value: () => [
          rect(300, 150, 180, 30),
          rect(300, 200, 320, 30),
        ],
      },
    });

    const target = {
      elementId: 'text',
      selector: { quote: '关键词跨到第二行' },
    } as const;
    expect(resolveVisualTargetGeometry(root, target)).toMatchObject({
      x: 20,
      y: 20,
      w: 50,
      h: 16,
      centerX: 45,
      centerY: 28,
    });
    expect(resolveVisualTargetGeometry(root, target, {
      quoteRect: 'first-fragment',
    })).toMatchObject({
      x: 20,
      y: 20,
      w: 18,
      h: 6,
      centerX: 29,
      centerY: 23,
    });
  });
  it('measures a tight title from glyphs without covering the neighboring China/Beijing nodes', () => {
    document.body.innerHTML = `
      <div id="canvas">
        <div data-slide-element-id="fact"><div class="base-element-text"><div class="element-content">
          <div class="text"><p>事实①：<strong>中国首都北京</strong></p></div>
        </div></div></div>
        <div data-slide-element-id="nodes"><div class="element-content">中国 → 北京</div></div>
      </div>
    `;
    const root = document.querySelector<HTMLElement>('#canvas')!;
    const title = root.querySelector<HTMLElement>('.element-content')!;
    setRect(root, rect(0, 0, 1000, 562.5));
    setRect(title, rect(80, 100, 400, 65));
    Object.defineProperty(Range.prototype, 'getClientRects', {
      configurable: true,
      value(this: Range) {
        return this.toString() === '事实①：' ? [rect(90, 110, 70, 24)] : [rect(160, 110, 180, 24)];
      },
    });
    const geometry = resolveVisualTargetGeometry(root, { elementId: 'fact' })!;
    const outline = padSpotlightGeometry(geometry);
    expect(geometry).toMatchObject({ x: 9, w: 25 });
    expect(outline.y * 562.5 / 100).toBe(106);
    expect((outline.y + outline.h) * 562.5 / 100).toBeCloseTo(138);
    expect((outline.y + outline.h) * 562.5 / 100).toBeLessThan(160);
  });

  it('keeps the final rendered line when text exceeds its saved height', () => {
    document.body.innerHTML = `<div id="canvas"><div data-slide-element-id="body">
      <div class="base-element-text"><div class="element-content"><div class="text">
        <p>第一行</p><p>完整末行</p>
      </div></div></div></div></div>`;
    const root = document.querySelector<HTMLElement>('#canvas')!;
    const body = root.querySelector<HTMLElement>('.element-content')!;
    setRect(body, rect(40, 350, 500, 50));
    Object.defineProperty(Range.prototype, 'getClientRects', {
      configurable: true,
      value(this: Range) {
        return this.toString() === '第一行' ? [rect(50, 360, 200, 28)] : [rect(50, 422, 300, 28)];
      },
    });
    expect(resolveVisualTarget(root, { elementId: 'body' })?.rect).toMatchObject({
      left: 50, top: 360, right: 350, bottom: 450,
    });
  });

  it('merges rich-text quote fragments on one line while retaining real line breaks', () => {
    document.body.innerHTML = `<div id="canvas"><div data-slide-element-id="quote">
      <div class="element-content">中国<strong>首都</strong>北京，继续换行</div>
    </div></div>`;
    const root = document.querySelector<HTMLElement>('#canvas')!;
    Object.defineProperties(Range.prototype, {
      getBoundingClientRect: { configurable: true, value: () => rect(100, 100, 200, 64) },
      getClientRects: { configurable: true, value: () => [
        rect(100, 100, 60, 24), rect(160, 102, 80, 20), rect(160, 102, 80, 20),
        rect(240, 100, 60, 24), rect(100, 140, 160, 24),
      ] },
    });
    expect(resolveVisualTarget(root, {
      elementId: 'quote', selector: { quote: '中国首都北京，继续换行' },
    })?.textRects).toMatchObject([
      { left: 100, top: 100, width: 200, height: 24 },
      { left: 100, top: 140, width: 160, height: 24 },
    ]);
  });

  it('unions explicit relation members, observes each, and rejects partial or ambiguous groups', () => {
    document.body.innerHTML = `<div id="canvas">
      <div data-slide-element-id="china"><div class="element-content"></div></div>
      <div data-slide-element-id="relation"><div class="element-content"></div></div>
      <div data-slide-element-id="beijing"><div class="element-content"></div></div>
    </div>`;
    const root = document.querySelector<HTMLElement>('#canvas')!;
    const members = Array.from(root.querySelectorAll<HTMLElement>('.element-content'));
    setRect(root, rect(0, 0, 1000, 562.5));
    setRect(members[0]!, rect(100, 200, 160, 70));
    setRect(members[1]!, rect(270, 220, 80, 24));
    setRect(members[2]!, rect(360, 200, 160, 70));
    const target = { elementId: 'china', targetElementIds: ['china', 'relation', 'beijing'] };
    expect(resolveVisualTarget(root, target)).toMatchObject({
      rect: { left: 100, top: 200, width: 420, height: 70 }, observeElements: members,
    });
    expect(visualTargetKey(target)).not.toBe(visualTargetKey({ ...target, targetElementIds: ['china', 'beijing'] }));
    for (const invalid of [
      { ...target, targetElementIds: ['china', 'missing'] },
      { ...target, targetElementIds: ['china'] },
      { ...target, targetElementIds: ['china', 'china'] },
      { ...target, targetElementIds: ['beijing', 'china'] },
      { ...target, selector: { quote: '中国' } },
    ]) expect(resolveVisualTarget(root, invalid)).toBeNull();
    setRect(members[2]!, rect(360, 200, 0, 0));
    expect(resolveVisualTarget(root, target)).toBeNull();
    members[2]!.parentElement!.remove();
    expect(resolveVisualTarget(root, target)).toBeNull();
  });

  it('splits a composite across unrelated teaching content while keeping adjacent members together', () => {
    document.body.innerHTML = '<div id="canvas">' + ['top', 'middle', 'bottom'].map(id =>
      `<div data-slide-element-id="${id}" data-slide-element-type="text"><div class="element-content">${id}</div></div>`
    ).join('') + '</div>';
    const root = document.querySelector<HTMLElement>('#canvas')!;
    const members = root.querySelectorAll('.element-content');
    setRect(members[0]!, rect(65, 90, 210, 30));
    setRect(members[1]!, rect(65, 160, 210, 30));
    setRect(members[2]!, rect(65, 230, 210, 30));
    const target = { elementId: 'top', targetElementIds: ['top', 'bottom'] };
    expect(resolveVisualTarget(root, target)?.memberRects).toMatchObject([
      { top: 90, height: 30 }, { top: 230, height: 30 },
    ]);
    expect(resolveVisualTarget(root, { ...target, targetElementIds: ['top', 'middle'] })?.memberRects).toBeUndefined();
    members[1]!.parentElement!.setAttribute('data-slide-element-type', 'shape');
    members[1]!.textContent = '';
    expect(resolveVisualTarget(root, target)?.memberRects).toBeUndefined();
  });

  it('measures a horizontal relation path including its scaled stroke when its wrapper is empty', () => {
    document.body.innerHTML = `<div id="canvas"><div data-slide-element-id="relation">
      <div class="base-element-line"><svg><path d="M0 0L120 0" stroke-width="4" /></svg></div>
    </div></div>`;
    const root = document.querySelector<HTMLElement>('#canvas')!;
    const path = root.querySelector<SVGPathElement>('path')!;
    setRect(root, rect(0, 0, 500, 281.25));
    setRect(path, rect(100, 70, 120, 0));
    Object.defineProperty(path, 'getScreenCTM', { value: () => ({ a: 0.5, b: 0, c: 0, d: 0.5 }) });
    expect(resolveVisualTarget(root, { elementId: 'relation' })?.rect).toMatchObject({
      left: 99, top: 69, width: 122, height: 2,
    });
    expect(resolveVisualTargetGeometry(root, { elementId: 'relation' })).not.toBeNull();
    setRect(path, rect(0, 0, 0, 0));
    expect(resolveVisualTarget(root, { elementId: 'relation' })).toBeNull();
  });

  it.each([0.5, 1, 1.5])('preserves four native pixels of padding at display scale %s', (scale) => {
    const geometry = { x: 20, y: 30, w: 40, h: 10, centerX: 40, centerY: 35 };
    const padded = padSpotlightGeometry(geometry, 1280, 720);
    expect((geometry.x - padded.x) * 1280 * scale / 100).toBeCloseTo(4 * scale);
    expect((geometry.y - padded.y) * 720 * scale / 100).toBeCloseTo(4 * scale);
    expect(padded.centerX).toBe(geometry.centerX);
    expect(padded.centerY).toBe(geometry.centerY);
  });

});
