import { render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PPTCodeElement, PPTImageElement, PPTTextElement } from '@openmaic/dsl';
import { WhiteboardDrawing, changedDrawingCodeLines, drawingSvgMarkup } from './whiteboard-drawing';

const text: PPTTextElement = { id: 'text', type: 'text', left: 40, top: 40, width: 300, height: 100, rotate: 0,
  content: '<p>原有<strong>完整</strong>文字</p><p>第二行</p>', defaultColor: '#123456', defaultFontName: 'Microsoft YaHei' };
const image: PPTImageElement = { id: 'icon', type: 'image', left: 40, top: 40, width: 100, height: 100, rotate: 0, fixedRatio: true,
  src: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" fill="none" stroke="#123456"><path d="M0 0L50 50"/><circle cx="50" cy="50" r="20"/></svg>') };
const nativeText = <div className="base-element-text"><div className="text" style={{ fontSize: 24 }} dangerouslySetInnerHTML={{ __html: text.content }} /></div>;

afterEach(() => { vi.restoreAllMocks(); });

describe('media-clock controlled whiteboard ink', () => {
  it('preserves complete rich text and its fonts while changing only the row mask, including backwards seeks', () => {
    const { container, rerender } = render(<WhiteboardDrawing element={text} progress={0.2}>{nativeText}</WhiteboardDrawing>);
    const content = container.querySelector<HTMLElement>('.text')!;
    expect(content.innerHTML).toBe(text.content);
    expect(content).toHaveStyle({ fontSize: '24px' });
    const first = content.style.maskImage;
    rerender(<WhiteboardDrawing element={text} progress={0.8}>{nativeText}</WhiteboardDrawing>);
    expect(content.style.maskImage).not.toBe(first);
    rerender(<WhiteboardDrawing element={text} progress={0.2}>{nativeText}</WhiteboardDrawing>);
    expect(content.style.maskImage).toBe(first);
    rerender(<WhiteboardDrawing element={text} progress={1}>{nativeText}</WhiteboardDrawing>);
    expect(content.style.maskImage).toBe('');
    expect(content.innerHTML).toBe(text.content);
  });

  it('uses actual browser row boxes rather than cutting HTML or revealing all lines at once', () => {
    const rect = (x: number, y: number, width: number, height: number) => ({ x, y, left: x, top: y, right: x + width, bottom: y + height, width, height, toJSON: () => ({}) });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => rect(0, 0, 100, 80));
    Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: () => [rect(0, 0, 100, 30), rect(0, 40, 100, 30)] });
    const { container } = render(<WhiteboardDrawing element={text} progress={0.25}>
      <div><div className="text">两行完整文本</div></div>
    </WhiteboardDrawing>);
    const mask = decodeURIComponent(container.querySelector<HTMLElement>('.text')!.style.maskImage);
    expect(mask).toContain('width="51"');
    expect(mask.match(/<rect/g)).toHaveLength(1);
    delete (Range.prototype as Partial<Range>).getClientRects;
  });

  it('draws safe compiler SVG geometry path by path and restores the native image on completion', () => {
    const native = <div><img src={image.src} alt="" /></div>;
    const { container, rerender } = render(<WhiteboardDrawing element={image} progress={0.25}>{native}</WhiteboardDrawing>);
    const overlay = container.querySelector('[data-whiteboard-vector-drawing]')!;
    expect(overlay).not.toBeNull();
    const path = overlay.querySelector<SVGElement>('path')!;
    const circle = overlay.querySelector<SVGElement>('circle')!;
    expect(path.style.strokeDashoffset).toBe('0.5');
    expect(circle.style.opacity).toBe('0');
    expect(container.querySelector<HTMLElement>('[data-whiteboard-drawing-native] > div')!.style.visibility).toBe('hidden');
    rerender(<WhiteboardDrawing element={image} progress={1}>{native}</WhiteboardDrawing>);
    expect(container.querySelector('[data-whiteboard-vector-drawing]')).toBeNull();
    expect(container.querySelector<HTMLElement>('[data-whiteboard-drawing-native] > div')!.style.visibility).toBe('');
  });

  it('rejects executable or remotely referenced SVG as inline geometry', () => {
    const src = (value: string) => 'data:image/svg+xml,' + encodeURIComponent(value);
    expect(drawingSvgMarkup(src('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'))).toBeUndefined();
    expect(drawingSvgMarkup(src('<svg xmlns="http://www.w3.org/2000/svg"><path onclick="bad()" d="M0 0L1 1"/></svg>'))).toBeUndefined();
    expect(drawingSvgMarkup(src('<svg xmlns="http://www.w3.org/2000/svg"><path fill="url(https://bad)" d="M0 0L1 1"/></svg>'))).toBeUndefined();
    expect(drawingSvgMarkup(image.src)).toContain('<circle');
  });

  it('keeps unchanged code rows fully visible and reveals only inserted or replaced rows', () => {
    expect(changedDrawingCodeLines('a\nb\nc', ['a', 'x', 'b', 'c'])).toEqual([false, true, false, false]);
    expect(changedDrawingCodeLines('a\nb\nc', ['a', 'x', 'c'])).toEqual([false, true, false]);
    const code: PPTCodeElement = { id: 'code', type: 'code', left: 0, top: 0, width: 400, height: 200, rotate: 0, language: 'python',
      lines: ['a', 'x', 'c'].map((content, i) => ({ id: `L${i}`, content })) };
    const native = <div className="base-element-code"><header>program.py</header><div className="overflow-auto"><div>{code.lines.map((line) => <div key={line.id}>{line.content}</div>)}</div></div></div>;
    const { container, rerender } = render(<WhiteboardDrawing element={code} previousCode={'a\nb\nc'} progress={0.5}>{native}</WhiteboardDrawing>);
    const rows = [...container.querySelectorAll<HTMLElement>('.overflow-auto > div > div')];
    expect(rows[0].style.maskImage).toBe('');
    expect(rows[1].style.maskImage).toContain('50%');
    expect(rows[2].style.maskImage).toBe('');
    rerender(<WhiteboardDrawing element={code} previousCode={'a\nb\nc'} progress={1}>{native}</WhiteboardDrawing>);
    expect(rows.every((row) => row.style.maskImage === '')).toBe(true);
  });

  it('immediately shows complete native content for reduced motion', () => {
    vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({ matches: true, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() } as unknown as MediaQueryList));
    const { container } = render(<WhiteboardDrawing element={text} progress={0.1}>{nativeText}</WhiteboardDrawing>);
    expect(container.querySelector<HTMLElement>('.text')!.style.maskImage).toBe('');
    expect(container.querySelector('[data-whiteboard-drawing-state]')).toHaveAttribute('data-whiteboard-drawing-state', 'complete');
    expect(container.querySelector('[data-whiteboard-drawing-progress]')).toHaveAttribute('data-whiteboard-drawing-progress', '1');
  });
});
