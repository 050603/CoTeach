import { render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PPTImageElement } from '@openmaic/dsl';
import { demonstrationSvgMarkup, WhiteboardDemonstration } from './whiteboard-demonstration';
import { WhiteboardDrawing } from './whiteboard-drawing';
import { WhiteboardElement } from './whiteboard-element';
import { I18nProvider } from '@openmaic/lib/hooks/use-i18n';
import { compileWhiteboardDemonstration } from '@openmaic/lib/whiteboard/demonstration';

const actor = (key: string, transition: string, target: [number, number, number], from: [number, number, number], content = '<rect x="0" y="0" width="120" height="70" fill="#ffffff" stroke="#123456"/>') =>
  `<g data-scene-key="${key}" transform="translate(${target[0]} ${target[1]})" opacity="${target[2]}" data-from-x="${from[0]}" data-from-y="${from[1]}" data-from-opacity="${from[2]}" data-scene-transition="${transition}">${content}</g>`;
const scene = (content: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 562" width="1000" height="562" data-teaching-scene="1">${content}</svg>`;
const source = scene(actor('known', 'hold', [20, 40, 1], [20, 40, 1])
  + actor('process', 'move', [200, 200, 1], [20, 120, 1])
  + actor('step-card', 'withdraw', [100, 160, 0], [100, 180, 1])
  + actor('next', 'reveal', [600, 180, 1], [600, 180, 0], '<path d="M0 0L100 50" fill="none" stroke="#123456"/><text x="10" y="30" font-family="Noto Sans SC" font-size="24" fill="#123456"><tspan x="10" dy="28">建立关系</tspan></text>'));
const data = (markup: string) => 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(markup);
const markup = () => demonstrationSvgMarkup(data(source))!;

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe('host-compiled teaching demonstration', () => {
  it('renders the real host compiler snapshots through reveal, linked movement and support withdrawal', () => {
    const binding = { speechId: 'speech', speechAnchor: { quote: '保持原讲稿' } };
    const compiled = compileWhiteboardDemonstration({ id: 'compiled', title: '检验依据', demonstration: {
      zones: [{ key: 'given', label: '示例' }, { key: 'result', label: '检验' }],
      objects: [
        { key: 'leaf', label: '叶片', visual: 'leaf', zone: 'given', role: 'evidence' },
        { key: 'card', label: '步骤卡', visual: 'card', zone: 'given', role: 'support' },
        { key: 'check', label: '核对依据', visual: 'checklist', zone: 'result', role: 'result' },
      ], relations: [{ key: 'relation', from: 'leaf', to: 'check', label: '依据' }],
    }, steps: [
      { ...binding, operations: [{ type: 'reveal', keys: ['leaf', 'card', 'check'], basis: '已有依据' }, { type: 'connect', keys: ['relation'], basis: '核对依据' }] },
      { ...binding, operations: [{ type: 'move', keys: ['leaf'], toZone: 'result', basis: '按依据归类' }] },
      { ...binding, operations: [{ type: 'withdraw', keys: ['card'], basis: '撤去过程支架' }] },
    ], exit: binding });
    expect(compiled.issues).toEqual([]);
    const snapshots = compiled.actions.filter((action) => action.type === 'wb_draw_image');
    expect(snapshots).toHaveLength(3);
    for (const snapshot of snapshots) expect(demonstrationSvgMarkup(snapshot.src)).toBeDefined();
    const { container } = render(<WhiteboardDemonstration markup={demonstrationSvgMarkup(snapshots[1].src)!} progress={0.5} />);
    expect(container.querySelector('[data-scene-key="relation:relation"] path[data-from-d]')).not.toBeNull();
    expect(container.querySelector<SVGGElement>('[data-scene-key="leaf"]')!.style.opacity).toBe('1');
  });

  it('keeps taught actors readable while new ink, movement and withdrawal share the same media fraction', () => {
    const { container } = render(<WhiteboardDemonstration markup={markup()} progress={0.5} />);
    const byKey = (key: string) => container.querySelector<SVGGElement>(`[data-scene-key="${key}"]`)!;
    expect(byKey('known').style.opacity).toBe('1');
    expect(byKey('known').querySelector('rect')!.style.strokeDashoffset).toBe('');
    expect(byKey('process').style.transform).toBe('translate(110px, 160px)');
    expect(byKey('process').style.opacity).toBe('1');
    expect(byKey('step-card').style.transform).toBe('translate(100px, 170px)');
    expect(byKey('step-card').style.opacity).toBe('0.5');
    expect(byKey('next').style.opacity).toBe('0.5');
    expect(byKey('next').querySelector('path')!.style.strokeDashoffset).toBe('0.375');
    expect(Number(byKey('next').querySelector('text')!.style.opacity)).toBeCloseTo(0.5);
    expect(container.querySelectorAll('[data-scene-key]')).toHaveLength(4);
  });

  it('does not advance while paused and deterministically restores backwards seeks', () => {
    vi.useFakeTimers();
    const validated = markup();
    const { container, rerender } = render(<WhiteboardDemonstration markup={validated} progress={0.2} />);
    const original = container.innerHTML;
    vi.advanceTimersByTime(3000);
    expect(container.innerHTML).toBe(original);
    rerender(<WhiteboardDemonstration markup={validated} progress={0.8} />);
    expect(container.innerHTML).not.toBe(original);
    rerender(<WhiteboardDemonstration markup={validated} progress={0.2} />);
    expect(container.innerHTML).toBe(original);
  });

  it('interpolates the fixed quadratic connector geometry with moving objects without redrawing it', () => {
    const validated = demonstrationSvgMarkup(data(scene(actor('connector', 'move', [0, 0, 1], [0, 0, 1],
      '<path d="M200 100Q300 40 400 100" data-from-d="M100 100Q200 40 300 100" fill="none" stroke="#123456"/>'))))!;
    const { container, rerender } = render(<WhiteboardDemonstration markup={validated} progress={0.5} />);
    const path = container.querySelector<SVGPathElement>('path')!;
    expect(path.getAttribute('d')).toBe('M150 100Q250 40 350 100');
    expect(path.style.strokeDashoffset).toBe('');
    rerender(<WhiteboardDemonstration markup={validated} progress={0.8} />);
    expect(path.getAttribute('d')).toBe('M189.6 100Q289.6 40 389.6 100');
    rerender(<WhiteboardDemonstration markup={validated} progress={0.5} />);
    expect(path.getAttribute('d')).toBe('M150 100Q250 40 350 100');
    rerender(<WhiteboardDemonstration markup={validated} progress={1} />);
    expect(path.getAttribute('d')).toBe('M200 100Q300 40 400 100');
    expect(path.parentElement!.style.transform).toBe('');
  });

  it('accepts only finite, self-contained numeric scene geometry', () => {
    expect(markup()).toContain('width="100%"');
    expect(markup()).toContain('建立关系');
    const base64 = btoa(String.fromCharCode(...new TextEncoder().encode(source)));
    expect(demonstrationSvgMarkup('data:image/svg+xml;base64,' + base64)).toContain('建立关系');
    expect(demonstrationSvgMarkup(data(source.replace('data-from-x="20"', 'data-from-x="NaN"')))).toBeUndefined();
    expect(demonstrationSvgMarkup(data(source.replace('data-from-y="40"', 'data-from-y="1e999"')))).toBeUndefined();
    expect(demonstrationSvgMarkup(data(source.replace('opacity="1"', 'opacity="2"')))).toBeUndefined();
    expect(demonstrationSvgMarkup(data(source.replace('width="120"', 'width="-5"')))).toBeUndefined();
    expect(demonstrationSvgMarkup(data(source.replace('data-scene-key="process"', 'data-scene-key="known"')))).toBeUndefined();
    expect(demonstrationSvgMarkup(data(source.replace('translate(20 40)', 'scale(2)')))).toBeUndefined();
    expect(demonstrationSvgMarkup(data(source.replace('data-from-opacity="1"', 'data-missing-opacity="1"')))).toBeUndefined();
    for (const invalid of ['M0 0L10 10', 'M0 0Q10 10 20 Infinity', 'M0 0Q10 10 20 20L30 30']) {
      expect(demonstrationSvgMarkup(data(scene(actor('connector', 'move', [0, 0, 1], [0, 0, 1],
        `<path d="M0 0Q10 10 20 20" data-from-d="${invalid}" fill="none" stroke="#123456"/>`))))).toBeUndefined();
    }
  });

  it('rejects scripts, SMIL, event attributes, external references and unapproved SVG namespaces', () => {
    for (const content of ['<script>alert(1)</script>', '<animate attributeName="opacity"/>', '<foreignObject><div/></foreignObject>',
      '<image href="https://example.com/private.svg"/>', '<a href="javascript:alert(1)"><text>link</text></a>',
      '<path d="M0 0L1 1" onclick="alert(1)"/>', '<path d="M0 0L1 1" fill="url(https://example.com)"/>',
      '<path d="M0 0L1 1" style="opacity:0"/>', '<text xmlns="http://www.w3.org/1999/xhtml">HTML</text>']) {
      expect(demonstrationSvgMarkup(data(scene(actor('bad', 'reveal', [0, 0, 1], [0, 0, 0], content))))).toBeUndefined();
    }
    expect(demonstrationSvgMarkup(data('<!DOCTYPE svg [<!ENTITY external SYSTEM "https://example.com">]>' + source))).toBeUndefined();
    expect(demonstrationSvgMarkup(data(source.replace('data-teaching-scene="1"', 'data-teaching-scene="0"')))).toBeUndefined();
  });

  it('keeps the completed scene inline to share local fonts and restores all its target geometry', () => {
    const image: PPTImageElement = { id: 'scene', type: 'image', src: data(source), left: 20, top: 30, width: 900, height: 506, rotate: 0, fixedRatio: true };
    const native = <div data-native-image="true"><img src={image.src} alt="板书演示" /></div>;
    const { container, rerender } = render(<WhiteboardDrawing element={image} progress={0.5}>{native}</WhiteboardDrawing>);
    expect(container.querySelector('[data-whiteboard-demonstration]')).not.toBeNull();
    expect(container.querySelector('[data-whiteboard-drawing-mode]')).toHaveAttribute('data-whiteboard-drawing-mode', 'demonstration');
    const nativeImage = container.querySelector<HTMLElement>('[data-native-image]')!;
    expect(nativeImage.style.visibility).toBe('hidden');
    expect(nativeImage.style.maskImage).toBe('');
    rerender(<WhiteboardDrawing element={image} progress={1}>{native}</WhiteboardDrawing>);
    expect(container.querySelector('[data-whiteboard-demonstration]')).not.toBeNull();
    expect(nativeImage.style.visibility).toBe('hidden');
    expect(container.querySelector('[data-whiteboard-scene-progress]')).toHaveAttribute('data-whiteboard-scene-progress', '1');
    expect(container.querySelector('g[data-scene-key="next"] path')!.getAttribute('pathLength')).toBeNull();
    expect(container.querySelector<SVGTextElement>('g[data-scene-key="next"] text')!.style.opacity).toBe('');
    expect(container.querySelector('img')).toHaveAttribute('src', image.src);
  });

  it('immediately shows the inline target state when reduced motion is requested', () => {
    vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({ matches: true, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() } as unknown as MediaQueryList));
    const image: PPTImageElement = { id: 'scene', type: 'image', src: data(source), left: 0, top: 0, width: 1000, height: 562, rotate: 0, fixedRatio: true };
    const { container } = render(<WhiteboardDrawing element={image} progress={0.3}><div><img src={image.src} alt="" /></div></WhiteboardDrawing>);
    expect(container.querySelector('[data-whiteboard-scene-progress]')).toHaveAttribute('data-whiteboard-scene-progress', '1');
    expect(container.querySelector('[data-whiteboard-drawing-progress]')).toHaveAttribute('data-whiteboard-drawing-progress', '1');
    expect(container.querySelector<HTMLElement>('[data-whiteboard-drawing-native] > div')!.style.visibility).toBe('hidden');
    expect(container.querySelector<SVGGElement>('[data-scene-key="step-card"]')!.style.opacity).toBe('');
    expect(container.querySelector('[data-scene-key="step-card"]')).toHaveAttribute('opacity', '0');
  });

  it('uses the same inline SVG in an editing preview even without a playback progress field', () => {
    const image: PPTImageElement = { id: 'scene', type: 'image', src: data(source), left: 0, top: 0, width: 1000, height: 562, rotate: 0, fixedRatio: true };
    const { container } = render(<I18nProvider><WhiteboardElement element={image} /></I18nProvider>);
    expect(container.querySelector('[data-whiteboard-demonstration]')).not.toBeNull();
    expect(container.querySelector('[data-whiteboard-scene-progress]')).toHaveAttribute('data-whiteboard-scene-progress', '1');
    expect(container.querySelector('text')).toHaveAttribute('font-family', 'Noto Sans SC');
  });
});
