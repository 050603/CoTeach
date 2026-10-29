import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { PPTElement } from '@openmaic/dsl';

vi.mock('@openmaic/lib/contexts/scene-context', () => ({
  useSceneSelector: () => ({ fontColor: '#333333', fontName: 'sans-serif' }),
}));
vi.mock('../components/element/TextElement/BaseTextElement', () => ({
  BaseTextElement: ({ elementInfo }: { elementInfo: { content: string } }) => <div className="element-content" dangerouslySetInnerHTML={{ __html: elementInfo.content }} />,
}));
vi.mock('../components/element/ShapeElement/BaseShapeElement', () => ({ BaseShapeElement: () => <div>shape</div> }));
vi.mock('../components/element/ImageElement/BaseImageElement', () => ({ BaseImageElement: () => <div>image</div> }));
vi.mock('../components/element/LineElement/BaseLineElement', () => ({ BaseLineElement: () => <div>line</div> }));
vi.mock('../components/element/ChartElement/BaseChartElement', () => ({ BaseChartElement: () => <div>chart</div> }));
vi.mock('../components/element/LatexElement/BaseLatexElement', () => ({ BaseLatexElement: () => <div>latex</div> }));
vi.mock('../components/element/TableElement/BaseTableElement', () => ({ BaseTableElement: () => <div>table</div> }));
vi.mock('../components/element/VideoElement/BaseVideoElement', () => ({ BaseVideoElement: () => <div>video</div> }));
vi.mock('../components/element/CodeElement/BaseCodeElement', () => ({ BaseCodeElement: () => <div>code</div> }));

import { ScreenElement } from './ScreenElement';

const text = { id: 'concept', type: 'text', content: '<p>贝叶斯推断</p>', top: 60, left: 120, width: 200, height: 80, rotate: 30, defaultFontName: 'sans-serif', defaultColor: '#333' } satisfies PPTElement;

describe('lecture reference element hit targets', () => {
  it('only creates click targets in selection mode and preserves ordinary playback content', () => {
    const view = render(<ScreenElement elementInfo={text} elementIndex={3} />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText('贝叶斯推断')).toBeTruthy();
    const onToggle = vi.fn();
    view.rerender(<ScreenElement elementInfo={text} elementIndex={3} referenceSelection={{ active: true, selectedIndex: -1, limitReached: false, onToggle, scale: 0.5 }} />);
    const target = screen.getByRole('button', { name: '引用贝叶斯推断' });
    expect(target.style.left).toBe('120px');
    expect(target.style.top).toBe('60px');
    expect(target.style.width).toBe('200px');
    expect(target.style.height).toBe('80px');
    expect(target.style.transform).toBe('rotate(30deg)');
    expect(target.style.transformOrigin).toBe('100px 40px');
    expect(target.style.zIndex).toBe('3');
    expect(target.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(target);
    expect(onToggle).toHaveBeenCalledWith('concept');
  });

  it('keeps selected targets removable at the limit, displays the matching order and removes keyboard targets after finishing', () => {
    const onToggle = vi.fn();
    const selection = { active: true, selectedIndex: 2, limitReached: true, onToggle, scale: 1 };
    const view = render(<ScreenElement elementInfo={text} elementIndex={2} referenceSelection={selection} />);
    const target = screen.getByRole('button', { name: '取消引用贝叶斯推断' });
    expect(target.getAttribute('aria-pressed')).toBe('true');
    expect(target.textContent).toBe('3');
    fireEvent.click(target);
    expect(onToggle).toHaveBeenCalledOnce();
    view.rerender(<ScreenElement elementInfo={text} elementIndex={2} referenceSelection={{ ...selection, selectedIndex: -1 }} />);
    fireEvent.click(screen.getByRole('button'));
    expect(onToggle).toHaveBeenCalledOnce();
    expect(screen.getByRole('button').getAttribute('aria-disabled')).toBe('true');
    view.rerender(<ScreenElement elementInfo={text} elementIndex={2} referenceSelection={{ ...selection, active: false }} />);
    expect(screen.queryByRole('button')).toBeNull();
    const retained = view.container.querySelector<HTMLButtonElement>('[data-lecture-reference-element]')!;
    expect(retained.tabIndex).toBe(-1);
    expect(retained.style.pointerEvents).toBe('none');
  });

  it('does not put empty decorative shapes or video content in the reference tab order', () => {
    const selection = { active: true, selectedIndex: -1, limitReached: false, onToggle: vi.fn(), scale: 1 };
    const view = render(<ScreenElement elementInfo={{ ...text, type: 'shape', text: undefined } as unknown as PPTElement} elementIndex={1} referenceSelection={selection} />);
    expect(screen.queryByRole('button')).toBeNull();
    view.rerender(<ScreenElement elementInfo={{ ...text, type: 'video', src: 'video.mp4' } as unknown as PPTElement} elementIndex={1} referenceSelection={selection} />);
    expect(screen.queryByRole('button')).toBeNull();
  });
});
