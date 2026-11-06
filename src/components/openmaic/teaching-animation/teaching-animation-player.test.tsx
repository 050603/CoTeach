import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TeachingAnimationPlayer } from './teaching-animation-player';
import type { TeachingAnimationResource } from '@openmaic/lib/teaching-animation/types';
import { isTeachingAnimationNodePainted, measureTeachingAnimationHtmlScene, teachingAnimationCopyTextIssues, type TeachingAnimationTextBounds } from './teaching-animation-html-player';
import { parseTeachingAnimationResource } from '@openmaic/lib/teaching-animation/resource';
const resource: TeachingAnimationResource = { kind: 'teaching-animation', version: 1, id: 'original-art', title: '比较',
  question: '变化说明什么？', rationale: '观察', visualIdea: '放大真实对象', sourceBasis: ['原稿'],
  manuscriptFingerprint: 'test', width: 1280, height: 720,
  layers: [{ id: 'art', kind: 'vector', label: '自创插画', width: 300, height: 200,
    svg: '<defs><linearGradient id="ink"><stop offset="0" stop-color="#123456"/></linearGradient></defs><path d="M0 0L200 100" fill="url(#ink)" stroke="#123456"/>' },
  { id: 'later', kind: 'text', label: '后续结论', text: '<script>不会执行</script>', width: 500, height: 100, fontSize: 32 }],
  beats: [{ id: 'one', speechId: 's', speechAnchor: { quote: '看这里' }, goal: '观察', explanation: '先观察', durationMs: 1500,
    poses: [{ layerId: 'art', x: 100, y: 100 }] },
  { id: 'two', speechId: 's2', speechAnchor: { quote: '再看' }, goal: '比较', explanation: '放大后比较', durationMs: 1500,
    poses: [{ layerId: 'art', x: 500, y: 100, scale: 1.5 }, { layerId: 'later', x: 100, y: 500 }] }],
  exit: { speechId: 's2', speechAnchor: { quote: '返回' } } };
beforeEach(() => vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }))));
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
it('keeps later controlled conditions as siblings of a self-closing authored formula through render, reveal and reverse seek', () => {
  const html = parseTeachingAnimationResource({ ...resource, version: 2, actionPolicy: 'authored-v1', layers: [], scene: {
    html: '<p data-node="given">保留原条件</p><span data-node="equation" data-math="x=1"/><p data-node="later">再核对定义域</p>', css: '' },
    beats: [{ ...resource.beats[0], poses: [], states: [{ nodeId: 'given' }, { nodeId: 'equation' }] },
      { ...resource.beats[1], poses: [], states: [{ nodeId: 'given' }, { nodeId: 'equation' }, { nodeId: 'later' }] }],
  })!;
  expect(html).toBeDefined();
  const { container, rerender } = render(<TeachingAnimationPlayer resource={html} beatIndex={0} progress={1} />);
  const shadow = container.querySelector('[data-animation-html-host]')!.shadowRoot!;
  const equation = shadow.querySelector('[data-node="equation"]')!, later = shadow.querySelector('[data-node="later"]');
  expect(equation.querySelector('.katex')).not.toBeNull(); expect(later).not.toBeNull();
  expect(equation.contains(later)).toBe(false); expect(later!.textContent).toBe('再核对定义域');
  expect(later!.getAttribute('aria-hidden')).toBe('true');
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={1} progress={1} />);
  expect(later!.getAttribute('aria-hidden')).toBe('false'); expect(equation.querySelector('.katex')).not.toBeNull();
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={0} progress={1} />);
  expect(later!.getAttribute('aria-hidden')).toBe('true'); expect(later!.textContent).toBe('再核对定义域');
});
it('diagnoses copied text crossing another retained value, preserving same-source starts, target identity and touching boundaries', () => {
  const bounds = (nodeId: string, left: number, right: number, text = '1'): TeachingAnimationTextBounds => ({ nodeId, text, left, right, top: 20, bottom: 48, precision: 'ink' });
  const copy = bounds('copy-1', 680, 698); const source = bounds('source-1', 535, 553); const third = bounds('source-3', 671, 689, '3');
  const motion = [{ nodeId: 'copy-1', fromNodeId: 'source-1', sameSourceText: true }];
  expect(teachingAnimationCopyTextIssues([copy, source, third], motion)[0]).toContain('source-3”可视字形重叠');
  expect(teachingAnimationCopyTextIssues([bounds('copy-1', 535, 553), source], motion)).toEqual([]);
  expect(teachingAnimationCopyTextIssues([bounds('copy-1', 535, 553), source], [{ ...motion[0], sameSourceText: false }])).toHaveLength(1);
  expect(teachingAnimationCopyTextIssues([copy, bounds('copy-1', 680, 698)], motion)).toEqual([]);
  expect(teachingAnimationCopyTextIssues([copy, bounds('other', 698, 720)], motion)).toEqual([]);
  expect(teachingAnimationCopyTextIssues([copy, bounds('other', 697.5, 720)], motion)).toEqual([]);
  // An unrelated collision at the final destination is still a real issue.
  expect(teachingAnimationCopyTextIssues([copy, bounds('other', 690, 720)], motion)).toHaveLength(1);
  expect(teachingAnimationCopyTextIssues([{ ...copy, precision: 'line-box' }, third], motion)[0]).toContain('需复核实际字形');
});
it('renders passive descendant formulas on exactly the existing parent reveal and restores the same identity on reverse seek', () => {
  const html = parseTeachingAnimationResource({ ...resource, version: 2, actionPolicy: 'authored-v1', layers: [], scene: {
    html: '<p data-node="given">除数非零</p><p data-node="operation"><span data-math="x=4"></span><span data-math="y=5"></span></p>', css: '' },
    beats: [{ ...resource.beats[0], poses: [], states: [{ nodeId: 'given' }] },
      { ...resource.beats[1], poses: [], states: [{ nodeId: 'given' }, { nodeId: 'operation' }] }],
  })!;
  const before = structuredClone(html);
  const { container, rerender } = render(<TeachingAnimationPlayer resource={html} beatIndex={0} progress={1} />);
  const shadow = container.querySelector('[data-animation-html-host]')!.shadowRoot!;
  const formulas = [...shadow.querySelectorAll<HTMLElement>('[data-math]')];
  expect(formulas).toHaveLength(2); expect(formulas.every(node => node.querySelector('.katex'))).toBe(true);
  expect(formulas.every(node => !node.hasAttribute('data-node'))).toBe(true);
  expect(isTeachingAnimationNodePainted(formulas[0])).toBe(false);
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={1} progress={1} />);
  expect(isTeachingAnimationNodePainted(formulas[0])).toBe(true);
  expect(shadow.querySelectorAll('[data-node]')).toHaveLength(2);
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={0} progress={1} />);
  expect(isTeachingAnimationNodePainted(formulas[0])).toBe(false);
  expect(shadow.querySelector('[data-math="x=4"]')).toBe(formulas[0]);
  expect(html).toEqual(before);
});
it('checks nested formula rendering and glyph bounds in addition to every existing owner/viewport check', () => {
  const host = document.createElement('div'); document.body.appendChild(host); const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = '<div data-animation-scene="html"><p data-node="operation"><span data-math="x" data-animation-formula-error="true"><span class="katex-html">x</span><span class="katex-mathml">assistive</span></span></p><p data-node="future" style="opacity:0;visibility:hidden"><span data-math="future" data-animation-formula-error="true">future</span></p></div>';
  const box = (bottom: number) => ({ left: 0, top: 0, right: 1000, bottom, width: 1000, height: bottom } as DOMRect);
  host.getBoundingClientRect = () => box(500); shadow.querySelector<HTMLElement>('[data-animation-scene]')!.getBoundingClientRect = () => box(500);
  shadow.querySelector<HTMLElement>('[data-node="operation"]')!.getBoundingClientRect = () => box(400);
  shadow.querySelector<HTMLElement>('[data-math="x"]')!.getBoundingClientRect = () => box(100);
  const range = vi.spyOn(document, 'createRange').mockImplementation(() => {
    let leaf: Node;
    return { setStart: (node: Node) => { leaf = node; }, setEnd: () => {}, getClientRects: () => [{ left: 10, right: 30, top: 90,
      bottom: leaf.textContent === 'x' ? 120 : 900, width: 20, height: leaf.textContent === 'x' ? 30 : 810 }] } as unknown as Range;
  });
  try {
    const issues = measureTeachingAnimationHtmlScene(shadow);
    expect(issues).toContain('公式“operation（子公式1）”无法排版');
    expect(issues.some(issue => issue.includes('公式“operation（子公式1）”') && issue.includes('超出自身排版区域'))).toBe(true);
    expect(issues.some(issue => issue.includes('超出当前显示区域'))).toBe(false);
    expect(issues.some(issue => issue.includes('future'))).toBe(false);
  } finally { range.mockRestore(); host.remove(); }
});
it('measures visible formula leaves beyond a valid host box while excluding hidden MathML and future nodes', () => {
  const host = document.createElement('div'); document.body.appendChild(host); const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = '<div data-animation-scene="html"><div data-node="formula" data-math="x" aria-hidden="false"><span class="katex-html">x</span><span class="katex-mathml">assistive</span></div><p data-node="future" aria-hidden="true" style="opacity:0;visibility:hidden">future</p></div>';
  const box = (bottom: number) => ({ left: 0, top: 0, right: 1000, bottom, width: 1000, height: bottom } as DOMRect);
  host.getBoundingClientRect = () => box(500); shadow.querySelector<HTMLElement>('[data-animation-scene]')!.getBoundingClientRect = () => box(500);
  shadow.querySelector<HTMLElement>('[data-node="formula"]')!.getBoundingClientRect = () => box(100);
  const range = vi.spyOn(document, 'createRange').mockImplementation(() => {
    let leaf: Node;
    return { setStart: (node: Node) => { leaf = node; }, setEnd: () => {}, getClientRects: () => [{ left: 10, right: 30, top: 90, bottom: leaf.textContent === 'x' ? 120 : 900, width: 20, height: leaf.textContent === 'x' ? 30 : 810 }] } as unknown as Range;
  });
  try {
    const issues = measureTeachingAnimationHtmlScene(shadow);
    expect(issues.some((issue) => issue.includes('公式“formula”') && issue.includes('超出自身排版区域'))).toBe(true);
    expect(issues.some((issue) => issue.includes('超出当前显示区域'))).toBe(false);
    expect(issues.some((issue) => issue.includes('future'))).toBe(false);
  } finally { range.mockRestore(); host.remove(); }
});
it('counts painted decorative SVG nodes while excluding CSS-hidden controlled ancestors', () => {
  const host = document.createElement('div'); document.body.appendChild(host);
  host.innerHTML = '<svg aria-hidden="true"><path data-node="return-path" d="M0 0L20 20" stroke="#123456"/></svg><section data-node="later" style="opacity:0"><svg aria-hidden="true"><path data-node="later-path" d="M0 0L20 20"/></svg></section>';
  try {
    expect(isTeachingAnimationNodePainted(host.querySelector('[data-node="return-path"]')!)).toBe(true);
    expect(isTeachingAnimationNodePainted(host.querySelector('[data-node="later-path"]')!)).toBe(false);
    host.querySelector<HTMLElement>('[data-node="later"]')!.style.opacity = '1';
    host.querySelector<HTMLElement>('[data-node="later"]')!.style.visibility = 'hidden';
    expect(isTeachingAnimationNodePainted(host.querySelector('[data-node="later-path"]')!)).toBe(false);
  } finally { host.remove(); }
});
it('renders an original resource and absolute moving frames without whiteboard elements or future text', () => {
  const { container, rerender } = render(<TeachingAnimationPlayer resource={resource} beatIndex={0} progress={1} />);
  expect(container.querySelector('[data-animation-layer="art"]')?.getAttribute('transform')).toContain('translate(100 100)');
  expect(container.querySelector('[data-animation-layer="later"]')).toBeNull();
  expect(container.textContent).not.toContain(resource.beats[0].explanation);
  expect(container.querySelector('linearGradient')?.id).toBe('original-art-art-ink');
  expect(container.querySelector('path')?.getAttribute('fill')).toBe('url(#original-art-art-ink)');
  rerender(<TeachingAnimationPlayer resource={resource} beatIndex={1} progress={0.5} />);
  expect(container.querySelector('[data-animation-layer="art"]')?.getAttribute('transform')).toContain('translate(300 100)');
  expect(container.querySelector('script')).toBeNull();
  const paused = container.innerHTML;
  rerender(<TeachingAnimationPlayer resource={resource} beatIndex={1} progress={0.5} />);
  expect(container.innerHTML).toBe(paused);
  rerender(<TeachingAnimationPlayer resource={resource} beatIndex={0} progress={1} />);
  expect(container.querySelector('[data-animation-layer="later"]')).toBeNull();
});
it('shows only the current beat terminal composition for reduced motion', () => {
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
  const { container } = render(<TeachingAnimationPlayer resource={resource} beatIndex={0} progress={0.2} />);
  expect(container.querySelector('[data-animation-progress]')?.getAttribute('data-animation-progress')).toBe('1');
  expect(container.querySelector('[data-animation-layer="later"]')).toBeNull();
});
it('keeps spaced SVG identifiers and their local gradient and clipping references together', () => {
  const spaced = structuredClone(resource);
  const art = spaced.layers[0];
  if (art.kind !== 'vector') throw new Error('Expected vector fixture');
  art.svg = `<defs><linearGradient id = 'ink'><stop offset="0" stop-color="#123456"/></linearGradient><clipPath id = "window"><rect width="200" height="100"/></clipPath></defs><path d="M0 0L200 100" fill="url(#ink)" clip-path="url(#window)"/>`;
  const { container } = render(<TeachingAnimationPlayer resource={spaced} beatIndex={0} progress={1} />);
  expect(container.querySelector('linearGradient')?.id).toBe('original-art-art-ink');
  expect(container.querySelector('clipPath')?.id).toBe('original-art-art-window');
  expect(container.querySelector('path')?.getAttribute('fill')).toBe('url(#original-art-art-ink)');
  expect(container.querySelector('path')?.getAttribute('clip-path')).toBe('url(#original-art-art-window)');
});
it('preserves authored and inherited translucent fills while revealing strokes and seeking backwards', () => {
  const drawing = (draw: number) => {
    const copy = structuredClone(resource);
    const art = copy.layers[0];
    if (art.kind !== 'vector') throw new Error('Expected vector fixture');
    art.svg = '<g fill-opacity="0.3"><rect width="200" height="100" fill="#abcabc" fill-opacity="0.4"/><circle cx="40" cy="40" r="30" fill="#123456"/></g>';
    copy.beats[0].poses[0].draw = draw;
    return copy;
  };
  const { container, rerender } = render(<TeachingAnimationPlayer resource={drawing(0.5)} beatIndex={0} progress={1} />);
  const rect = () => container.querySelector('rect')!;
  const circle = () => container.querySelector('circle')!;
  expect(parseFloat(rect().style.fillOpacity)).toBeCloseTo(0.2);
  expect(parseFloat(circle().style.fillOpacity)).toBeCloseTo(0.15);
  rerender(<TeachingAnimationPlayer resource={drawing(0.75)} beatIndex={0} progress={1} />);
  expect(parseFloat(rect().style.fillOpacity)).toBeCloseTo(0.3);
  expect(parseFloat(circle().style.fillOpacity)).toBeCloseTo(0.225);
  rerender(<TeachingAnimationPlayer resource={drawing(1)} beatIndex={0} progress={1} />);
  expect(rect().style.fillOpacity).toBe('');
  expect(rect().getAttribute('fill-opacity')).toBe('0.4');
  rerender(<TeachingAnimationPlayer resource={drawing(0.5)} beatIndex={0} progress={1} />);
  expect(parseFloat(rect().style.fillOpacity)).toBeCloseTo(0.2);
  expect(parseFloat(circle().style.fillOpacity)).toBeCloseTo(0.15);
});

it('renders v2 as an isolated normal DOM scene, revealing only media-clock states and restoring backwards', () => {
  const html: TeachingAnimationResource = { ...resource, version: 2, layers: [], scene: {
    html: '<section class="work"><p data-node="given">除数不为零</p><div class="step" data-node="old" data-math="\\frac{14}{2}=7"></div><p class="step" data-node="new">x=4</p><pre><code><span data-node="line">sum += x;</span></code></pre></section>',
    css: '.work{display:grid;gap:24px;font-size:32px}.step{grid-area:2 / 1}' },
    beats: [{ ...resource.beats[0], poses: [], states: [{ nodeId: 'given' }, { nodeId: 'old' }] },
      { ...resource.beats[1], poses: [], states: [{ nodeId: 'given' }, { nodeId: 'new', emphasis: true }, { nodeId: 'line', emphasis: true }] }] };
  const { container, rerender } = render(<TeachingAnimationPlayer resource={html} beatIndex={0} progress={1} />);
  const shadow = container.querySelector('[data-animation-html-host]')!.shadowRoot!;
  expect(container.querySelector('foreignObject')).toBeNull();
  expect(shadow.querySelector('.work')).not.toBeNull();
  expect(shadow.querySelector('[data-node="old"] .katex')).not.toBeNull();
  expect(shadow.querySelector('link')?.getAttribute('href')).toBe('/api/openmaic/interactive-runtime/katex/0.18.2/katex.min.css');
  expect(shadow.querySelector('[data-node="new"]')?.getAttribute('aria-hidden')).toBe('true');
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={1} progress={0.5} />);
  expect(shadow.querySelector<HTMLElement>('[data-node="old"]')?.style.opacity).toBe('0');
  expect(shadow.querySelector<HTMLElement>('[data-node="new"]')?.style.opacity).toBe('0.5');
  expect(shadow.querySelector('[data-node="line"]')?.getAttribute('data-animation-emphasis')).toBe('true');
  const paused = shadow.innerHTML;
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={1} progress={0.5} />);
  expect(shadow.innerHTML).toBe(paused);
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={0} progress={1} />);
  expect(shadow.querySelector('[data-node="old"]')?.getAttribute('aria-hidden')).toBe('false');
  expect(shadow.querySelector('[data-node="line"]')?.getAttribute('aria-hidden')).toBe('true');
});

it('samples the real SVG path rather than interpolating a tracer diagonally, including reverse seek reset', () => {
  const html: TeachingAnimationResource = { ...resource, version: 2, layers: [], scene: {
    html: '<svg data-node="diagram" viewBox="0 0 200 200"><path id="return" d="M0 0H100V100" stroke="#243446" fill="none"/><circle data-node="actor" cx="4" cy="4" r="5" fill="#c88a25"/></svg>', css: '' },
    beats: [{ ...resource.beats[0], poses: [], states: [{ nodeId: 'diagram' }, { nodeId: 'actor' }] },
      { ...resource.beats[1], poses: [], states: [{ nodeId: 'diagram' }, { nodeId: 'actor', trace: { pathId: 'return' } }] }] };
  const { container, rerender } = render(<TeachingAnimationPlayer resource={html} beatIndex={0} progress={1} />);
  const shadow = container.querySelector('[data-animation-html-host]')!.shadowRoot!;
  const path = shadow.querySelector('path')!;
  Object.defineProperty(path, 'getTotalLength', { value: () => 200 });
  Object.defineProperty(path, 'getPointAtLength', { value: (distance: number) => distance <= 100 ? { x: distance, y: 0 } : { x: 100, y: distance - 100 } });
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={1} progress={0.5} />);
  expect(shadow.querySelector('circle')?.getAttribute('cx')).toBe('100');
  expect(shadow.querySelector('circle')?.getAttribute('cy')).toBe('0');
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={1} progress={0.75} />);
  expect(shadow.querySelector('circle')?.getAttribute('cy')).toBe('50');
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={0} progress={1} />);
  expect(shadow.querySelector('circle')?.getAttribute('cx')).toBe('4');
  expect(shadow.querySelector('circle')?.getAttribute('cy')).toBe('4');
});

it('moves a copied HTML value from the measured source while preserving its normal layout and absolute seek state', () => {
  const html: TeachingAnimationResource = { ...resource, version: 2, layers: [], scene: {
    html: '<div class="values"><p data-node="original">[1, 2, 3]</p><p data-node="copy">[1, 2, 3]</p></div>', css: '.values{display:flex;gap:40px;font-size:32px}' },
    beats: [{ ...resource.beats[0], poses: [], states: [{ nodeId: 'original' }] },
      { ...resource.beats[1], poses: [], states: [{ nodeId: 'original' }, { nodeId: 'copy', fromNodeId: 'original' }] }] };
  const { container, rerender } = render(<TeachingAnimationPlayer resource={html} beatIndex={0} progress={1} />);
  const shadow = container.querySelector('[data-animation-html-host]')!.shadowRoot!;
  const source = shadow.querySelector<HTMLElement>('[data-node="original"]')!; const copy = shadow.querySelector<HTMLElement>('[data-node="copy"]')!;
  source.getBoundingClientRect = () => ({ left: 10, top: 20, width: 160, height: 44 } as DOMRect);
  copy.getBoundingClientRect = () => ({ left: 210, top: 120, width: 160, height: 44 } as DOMRect);
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={1} progress={0.5} />);
  expect(copy.style.transform).toBe('translate(-100px, -50px)');
  expect(source.style.transform).toBe('');
  expect(copy.style.transform).not.toContain('scale');
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={1} progress={1} />);
  expect(copy.style.transform).toBe('translate(0px, 0px)');
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={1} progress={0.5} />);
  expect(copy.style.transform).toBe('translate(-100px, -50px)');
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={0} progress={1} />);
  expect(copy.style.transform).toBe(''); expect(copy.getAttribute('aria-hidden')).toBe('true');
});

it('rotates one stable SVG object about its measured center and restores the authored transform on reverse seek', () => {
  const html: TeachingAnimationResource = { ...resource, version: 2, layers: [], scene: {
    html: '<svg data-node="diagram" viewBox="0 0 200 100"><g data-node="switch" transform="translate(4 5)"><path d="M10 30H90" stroke="#243446"/></g></svg>', css: '' },
    beats: [{ ...resource.beats[0], poses: [], states: [{ nodeId: 'diagram' }, { nodeId: 'switch', rotate: -30 }] },
      { ...resource.beats[1], poses: [], states: [{ nodeId: 'diagram' }, { nodeId: 'switch', rotate: 0 }] }] };
  const { container, rerender } = render(<TeachingAnimationPlayer resource={html} beatIndex={0} progress={0} />);
  const shadow = container.querySelector('[data-animation-html-host]')!.shadowRoot!;
  const object = shadow.querySelector('[data-node="switch"]')!;
  Object.defineProperty(object, 'getBBox', { value: () => ({ x: 10, y: 20, width: 80, height: 20 }) });
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={1} progress={0.5} />);
  expect(object.getAttribute('transform')).toBe('translate(4 5) rotate(-15 50 30)');
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={1} progress={1} />);
  expect(object.getAttribute('transform')).toBe('translate(4 5)');
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={0} progress={1} />);
  expect(object.getAttribute('transform')).toBe('translate(4 5) rotate(-30 50 30)');
});

it('keeps the real switch hinge fixed and composes path motion with pivot rotation without accumulating transforms', () => {
  const html: TeachingAnimationResource = { ...resource, version: 2, layers: [], scene: {
    html: '<svg data-node="diagram" viewBox="0 0 200 100"><path id="motion" d="M0 0H100V100" stroke="#243446" fill="none"/><g data-node="switch" transform="translate(4 5)"><path d="M0 0H80" stroke="#243446"/></g></svg>', css: '' },
    beats: [{ ...resource.beats[0], poses: [], states: [{ nodeId: 'diagram' }, { nodeId: 'switch', rotate: -45, rotateOrigin: { x: 0, y: 0 } }] },
      { ...resource.beats[1], poses: [], states: [{ nodeId: 'diagram' }, { nodeId: 'switch', rotate: 0, rotateOrigin: { x: 0, y: 0 }, trace: { pathId: 'motion' } }] }] };
  const { container, rerender } = render(<TeachingAnimationPlayer resource={html} beatIndex={0} progress={0} />);
  const shadow = container.querySelector('[data-animation-html-host]')!.shadowRoot!; const path = shadow.querySelector('#motion')!;
  const object = shadow.querySelector('[data-node="switch"]')!;
  Object.defineProperty(object, 'getBBox', { value: () => ({ x: 0, y: 0, width: 80, height: 0 }) });
  Object.defineProperty(path, 'getTotalLength', { value: () => 200 });
  Object.defineProperty(path, 'getPointAtLength', { value: (distance: number) => distance <= 100 ? { x: distance, y: 0 } : { x: 100, y: distance - 100 } });
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={0} progress={1} />);
  // The pivot is the contact (0,0), not the lever's bounding-box center (40,0).
  expect(object.getAttribute('transform')).toBe('translate(4 5) rotate(-45 0 0)');
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={1} progress={0.5} />);
  expect(object.getAttribute('transform')).toBe('translate(100 0) translate(4 5) rotate(-22.5 0 0)');
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={1} progress={1} />);
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={1} progress={0.5} />);
  expect(object.getAttribute('transform')).toBe('translate(100 0) translate(4 5) rotate(-22.5 0 0)');
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={0} progress={1} />);
  expect(object.getAttribute('transform')).toBe('translate(4 5) rotate(-45 0 0)');
});

it('uses only selected short entrances while ordinary text appears immediately, with stable layout and reverse-seek restoration', () => {
  const html: TeachingAnimationResource = { ...resource, version: 2, actionPolicy: 'authored-v1', layers: [], scene: {
    html: '<section class="tokens"><p data-node="ordinary">已知上下文</p><span data-node="un">un</span><span data-node="belie">belie</span><span data-node="vable">vable</span></section>',
    css: '.tokens{display:flex;gap:24px;font-size:32px}' },
    beats: [{ ...resource.beats[0], poses: [], states: ['ordinary', 'un', 'belie'].map((nodeId) => ({ nodeId })), actions: [
      { nodeId: 'un', effect: 'pop', reason: '识别第一个实际token', at: 0, durationMs: 300 },
      { nodeId: 'belie', effect: 'pop', reason: '接着识别第二个token', at: 0.4, durationMs: 300 },
    ] }, { ...resource.beats[1], poses: [], states: ['ordinary', 'un', 'belie', 'vable'].map((nodeId) => ({ nodeId })) }] };
  const { container, rerender } = render(<TeachingAnimationPlayer resource={html} beatIndex={0} progress={0} eventDurationMs={10000} />);
  const shadow = container.querySelector('[data-animation-html-host]')!.shadowRoot!;
  const node = (id: string) => shadow.querySelector<HTMLElement>(`[data-node="${id}"]`)!;
  expect(node('ordinary').style.opacity).toBe('1'); expect(node('ordinary').style.transform).toBe('');
  expect(node('un').style.opacity).toBe('1'); expect(node('belie').getAttribute('aria-hidden')).toBe('true');
  expect(node('ordinary').getAttribute('data-animation-emphasis')).toBe('false');
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={0} progress={0.015} eventDurationMs={10000} />);
  expect(node('un').style.transform).toBe('translate(0px, -6px)');
  expect(node('un').style.transform).not.toContain('scale');
  const paused = shadow.innerHTML;
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={0} progress={0.015} eventDurationMs={10000} />);
  expect(shadow.innerHTML).toBe(paused);
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={0} progress={0.415} eventDurationMs={10000} />);
  expect(node('un').style.transform).toBe(''); expect(node('belie').style.transform).toContain('-6');
  expect(node('vable').getAttribute('aria-hidden')).toBe('true');
  expect(node('un').style.fontSize).toBe(''); // inherited authored size, never rewritten
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={1} progress={0} eventDurationMs={10000} />);
  expect(node('vable').style.opacity).toBe('1');
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={0} progress={0.015} eventDurationMs={10000} />);
  expect(node('un').style.transform).toBe('translate(0px, -6px)');
  expect(node('un').getAttribute('data-animation-actions')).toBe('{"pop":0.5}');
  expect(node('belie').getAttribute('aria-hidden')).toBe('true');
  expect(node('vable').getAttribute('aria-hidden')).toBe('true');
});

it('renders explicit draw, trace, pivot rotation and light emphasis on the media clock, retaining completed geometry across beats', () => {
  const html: TeachingAnimationResource = { ...resource, version: 2, actionPolicy: 'authored-v1', layers: [], scene: {
    html: '<p data-node="label">通路形成</p><svg data-node="diagram" viewBox="0 0 200 100"><path data-node="wire" id="route" d="M0 0H100V100" stroke="#243446" fill="none"/><g data-node="arm" transform="translate(4 5)"><path d="M0 0H80" stroke="#243446"/></g></svg>', css: 'p{font-size:32px}' },
    beats: [{ ...resource.beats[0], poses: [], states: ['label', 'diagram', 'wire', 'arm'].map((nodeId) => ({ nodeId })), actions: [
      { nodeId: 'wire', effect: 'draw', reason: '建立真实连接', at: 0, durationMs: 300 },
      { nodeId: 'label', effect: 'highlight', reason: '关注通路条件', at: 0, durationMs: 300 },
      { nodeId: 'arm', effect: 'rotate', reason: '绕接触点变化', at: 0, durationMs: 300, from: 0, to: 90, origin: { x: 0, y: 0 } },
      { nodeId: 'arm', effect: 'trace', reason: '对象沿实际路径移动', at: 0, durationMs: 300, pathId: 'route' },
    ] }, { ...resource.beats[1], poses: [], states: ['label', 'diagram', 'wire', 'arm'].map((nodeId) => ({ nodeId })) }] };
  const { container, rerender } = render(<TeachingAnimationPlayer resource={html} beatIndex={0} progress={0} eventDurationMs={10000} />);
  const shadow = container.querySelector('[data-animation-html-host]')!.shadowRoot!;
  const route = shadow.querySelector<SVGElement>('#route')!;
  Object.defineProperty(route, 'getTotalLength', { value: () => 200 });
  Object.defineProperty(route, 'getPointAtLength', { value: (distance: number) => distance <= 100 ? { x: distance, y: 0 } : { x: 100, y: distance - 100 } });
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={0} progress={0.015} eventDurationMs={10000} />);
  expect(route.style.strokeDashoffset).toBe('0.5');
  const arm = shadow.querySelector('[data-node="arm"]')!;
  expect(arm.getAttribute('transform')).toBe('translate(100 0) translate(4 5) rotate(45 0 0)');
  const label = shadow.querySelector<HTMLElement>('[data-node="label"]')!;
  expect(label.style.boxShadow).toBe(''); expect(label.querySelector<HTMLElement>('[data-animation-ink]')!.style.backgroundColor).toContain('rgba'); expect(label.style.outline).toBe('');
  expect(label.getAttribute('data-animation-emphasis')).toBe('false');
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={1} progress={0} eventDurationMs={10000} />);
  expect(arm.getAttribute('transform')).toBe('translate(100 100) translate(4 5) rotate(90 0 0)');
  expect(label.style.boxShadow).toBe(''); expect(route.style.strokeDashoffset).toBe('');
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={0} progress={0.015} eventDurationMs={10000} />);
  expect(arm.getAttribute('transform')).toBe('translate(100 0) translate(4 5) rotate(45 0 0)');
});

it('draws strokes owned by an HTML semantic wrapper without animating its text or losing nested node ownership on seeks', () => {
  const states = ['explanation', 'label', 'diagram', 'arrow', 'shaft'].map((nodeId) => ({ nodeId }));
  const html = parseTeachingAnimationResource({ ...resource, version: 2, actionPolicy: 'authored-v1', layers: [], scene: {
    html: '<section data-node="explanation"><p data-node="label">沿实际关系建立连接</p><svg data-node="diagram" viewBox="0 0 200 100"><defs><clipPath id="window"><rect width="200" height="100"/></clipPath></defs><g data-node="arrow" fill-opacity="0.3"><path data-node="shaft" d="M10 70Q70 10 170 50" stroke="#243446" fill="none" stroke-linecap="round"/><polyline points="155,35 170,50 150,59" stroke="#243446" fill="none"/><rect x="20" y="20" width="20" height="20" fill="#c88a25" stroke="#243446"/></g></svg></section>', css: 'p{font-size:32px}' },
    beats: [{ ...resource.beats[0], poses: [], states }, { ...resource.beats[1], poses: [], states, actions: [
      { nodeId: 'explanation', effect: 'draw', reason: '沿实际连接逐步绘出箭头', at: 0, durationMs: 1000 },
    ] }],
  })!;
  expect(html).toBeDefined();
  const { container, rerender } = render(<TeachingAnimationPlayer resource={html} beatIndex={0} progress={1} eventDurationMs={1000} />);
  const shadow = container.querySelector('[data-animation-html-host]')!.shadowRoot!;
  const shaft = shadow.querySelector<SVGElement>('[data-node="shaft"]')!; const head = shadow.querySelector<SVGElement>('polyline')!;
  const fill = shadow.querySelector<SVGElement>('g rect')!; const label = shadow.querySelector<HTMLElement>('[data-node="label"]')!;
  // jsdom omits inherited SVG presentation from computed style; the browser
  // uses this same 0.3 base before applying host-owned partial drawing.
  const computedStyle = globalThis.getComputedStyle;
  vi.spyOn(globalThis, 'getComputedStyle').mockImplementation((element, pseudo) => {
    const style = computedStyle(element, pseudo);
    return element instanceof SVGElement ? new Proxy(style, { get: (target, property) => property === 'fillOpacity'
      ? element.closest('[fill-opacity]')?.getAttribute('fill-opacity') ?? '1' : Reflect.get(target, property, target) }) : style;
  });
  expect(shaft.style.strokeDashoffset).toBe('');
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={1} progress={0.5} eventDurationMs={1000} />);
  expect(shaft.style.strokeDashoffset).toBe('0.5'); expect(head.style.strokeDashoffset).toBe('0.5');
  expect(parseFloat(fill.style.fillOpacity)).toBeCloseTo(0.15);
  expect(label.style.opacity).toBe('1'); expect(label.style.transform).toBe('');
  expect(shadow.querySelector('clipPath rect')!.hasAttribute('pathLength')).toBe(false);
  const paused = shadow.innerHTML;
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={1} progress={0.5} eventDurationMs={1000} />);
  expect(shadow.innerHTML).toBe(paused);
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={1} progress={1} eventDurationMs={1000} />);
  expect(shaft.style.strokeDashoffset).toBe(''); expect(fill.style.fillOpacity).toBe('');
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={1} progress={0.5} eventDurationMs={1000} />);
  expect(shaft.style.strokeDashoffset).toBe('0.5'); expect(parseFloat(fill.style.fillOpacity)).toBeCloseTo(0.15);
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={0} progress={1} eventDurationMs={1000} />);
  expect(shaft.style.strokeDashoffset).toBe(''); expect(head.style.strokeDashoffset).toBe(''); expect(fill.style.fillOpacity).toBe('');
  expect(shadow.querySelector('g')!.getAttribute('fill-opacity')).toBe('0.3');
});

it('keeps a group draw over default child states while an explicitly drawn child owns its separate progress and endpoint', () => {
  const states = ['diagram', 'route', 'shaft', 'tip'].map((nodeId) => ({ nodeId }));
  const html = parseTeachingAnimationResource({ ...resource, version: 2, actionPolicy: 'authored-v1', layers: [], scene: {
    html: '<svg data-node="diagram" viewBox="0 0 200 100"><g data-node="route"><path data-node="shaft" d="M0 80Q70 10 170 40" stroke="#243446" fill="none"/><path data-node="tip" d="M155 25L170 40L150 50" stroke="#243446" fill="none"/><circle cx="5" cy="80" r="4" stroke="#243446" fill="none"/></g></svg>', css: '' },
    beats: [{ ...resource.beats[0], poses: [], states, actions: [
      { nodeId: 'route', effect: 'draw', reason: '先画出路线', at: 0, durationMs: 1000, to: 0.8 },
      { nodeId: 'tip', effect: 'draw', reason: '最后补充指向', at: 0, durationMs: 2000, to: 0.6 },
    ] }, { ...resource.beats[1], poses: [], states }],
  })!;
  expect(html).toBeDefined();
  const { container, rerender } = render(<TeachingAnimationPlayer resource={html} beatIndex={0} progress={0.25} eventDurationMs={2000} />);
  const shadow = container.querySelector('[data-animation-html-host]')!.shadowRoot!;
  const shaft = shadow.querySelector<SVGElement>('[data-node="shaft"]')!; const tip = shadow.querySelector<SVGElement>('[data-node="tip"]')!;
  const origin = shadow.querySelector<SVGElement>('circle')!;
  expect(parseFloat(shaft.style.strokeDashoffset)).toBeCloseTo(0.6); expect(parseFloat(origin.style.strokeDashoffset)).toBeCloseTo(0.6);
  expect(parseFloat(tip.style.strokeDashoffset)).toBeCloseTo(0.90625);
  const frame = () => [shaft, tip, origin].map((node) => ({ dash: node.style.strokeDashoffset, fill: node.style.fillOpacity,
    pathLength: node.getAttribute('pathLength'), actions: node.getAttribute('data-animation-actions') }));
  const paused = frame();
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={1} progress={0} eventDurationMs={2000} />);
  expect(parseFloat(shaft.style.strokeDashoffset)).toBeCloseTo(0.2); expect(parseFloat(tip.style.strokeDashoffset)).toBeCloseTo(0.4);
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={0} progress={0.25} eventDurationMs={2000} />);
  expect(frame()).toEqual(paused);
});

it('clears grouped drawing styles when reduced motion selects the terminal frame and restores the absolute frame when re-enabled', () => {
  let update = () => {};
  const query = { matches: false, addEventListener: (_type: string, listener: () => void) => { update = listener; }, removeEventListener: vi.fn() };
  vi.stubGlobal('matchMedia', vi.fn(() => query));
  const html: TeachingAnimationResource = { ...resource, version: 2, actionPolicy: 'authored-v1', layers: [], scene: {
    html: '<svg data-node="diagram" viewBox="0 0 200 100"><g data-node="arrow"><path data-node="shaft" d="M0 50H180" stroke="#243446" fill="none"/></g></svg>', css: '' },
    beats: [{ ...resource.beats[0], poses: [], states: ['diagram', 'arrow', 'shaft'].map((nodeId) => ({ nodeId })), actions: [
      { nodeId: 'arrow', effect: 'draw', reason: '画出关系', at: 0, durationMs: 1000 },
    ] }],
  };
  const { container } = render(<TeachingAnimationPlayer resource={html} beatIndex={0} progress={0.5} eventDurationMs={1000} />);
  const shaft = container.querySelector('[data-animation-html-host]')!.shadowRoot!.querySelector<SVGElement>('path')!;
  expect(shaft.style.strokeDashoffset).toBe('0.5');
  act(() => { query.matches = true; update(); });
  expect(shaft.style.strokeDashoffset).toBe(''); expect(shaft.hasAttribute('pathLength')).toBe(false);
  act(() => { query.matches = false; update(); });
  expect(shaft.style.strokeDashoffset).toBe('0.5');
});

it('pops nested SVG objects by six screen pixels through scaled and rotated parents, preserving geometry on forward and reverse seeks', () => {
  const states = ['diagram', 'frame', 'object', 'dot'].map((nodeId) => ({ nodeId }));
  const html = parseTeachingAnimationResource({ ...resource, version: 2, actionPolicy: 'authored-v1', layers: [], scene: {
    html: '<svg data-node="diagram" viewBox="0 0 200 100"><g data-node="frame" transform="translate(50 40) rotate(90) scale(2)"><g data-node="object" transform="translate(4 5)"><path d="M0 0H30" stroke="#243446" fill="none"/></g></g><circle data-node="dot" cx="150" cy="50" r="5" fill="#c88a25"/></svg>', css: '' },
    beats: [{ ...resource.beats[0], poses: [], states, actions: [
      { nodeId: 'object', effect: 'pop', reason: '引入当前观察对象', at: 0, durationMs: 300 },
      { nodeId: 'dot', effect: 'pop', reason: '引入对应观察点', at: 0, durationMs: 300 },
    ] }, { ...resource.beats[1], poses: [], states }],
  })!;
  expect(html).toBeDefined();
  const { container, rerender } = render(<TeachingAnimationPlayer resource={html} beatIndex={0} progress={0} eventDurationMs={10000} />);
  const shadow = container.querySelector('[data-animation-html-host]')!.shadowRoot!;
  const frame = shadow.querySelector('[data-node="frame"]')!; const object = shadow.querySelector('[data-node="object"]')!;
  const dot = shadow.querySelector('[data-node="dot"]')!;
  Object.defineProperty(frame, 'getScreenCTM', { value: () => ({ a: 0, b: 2, c: -2, d: 0, e: 100, f: 80 }) });
  Object.defineProperty(shadow.querySelector('svg')!, 'getScreenCTM', { value: () => ({ a: 0.5, b: 0, c: 0, d: 0.5, e: 0, f: 0 }) });
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={0} progress={0.015} eventDurationMs={10000} />);
  // The group needs (-3,0) in its rotated parent, the dot (0,-12) in
  // the half-scale SVG. Both produce the same (0,-6) screen displacement.
  expect(object.getAttribute('transform')).toBe('translate(-3 0) translate(4 5)');
  expect(dot.getAttribute('transform')).toBe('translate(0 -12)');
  expect(frame.getAttribute('transform')).toBe('translate(50 40) rotate(90) scale(2)');
  const paused = object.getAttribute('transform');
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={0} progress={0.015} eventDurationMs={10000} />);
  expect(object.getAttribute('transform')).toBe(paused);
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={0} progress={0.04} eventDurationMs={10000} />);
  expect(object.getAttribute('transform')).toBe('translate(4 5)'); expect(dot.hasAttribute('transform')).toBe(false);
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={1} progress={0} eventDurationMs={10000} />);
  expect(object.getAttribute('transform')).toBe('translate(4 5)');
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={0} progress={0.015} eventDurationMs={10000} />);
  expect(object.getAttribute('transform')).toBe(paused); expect(dot.getAttribute('transform')).toBe('translate(0 -12)');
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={0} progress={0} eventDurationMs={10000} />);
  expect(object.getAttribute('transform')).toBe('translate(4 5)'); expect(dot.hasAttribute('transform')).toBe(false);
});

it.each([
  { dash: '10 5', offset: '3', expected: [0.1, 0.05, 0.1, 0.05, 0.1, 0.05, 0.08, 2], phase: 0.03, progress: 0.5 },
  { dash: '10 5', offset: '-3', expected: [0.1, 0.05, 0.1, 0.05, 0.1, 0.05, 0.1, 0.05, 0.02, 2], phase: 0.12, progress: 0.5 },
  { dash: '6 2 3', offset: '0', expected: [0.06, 0.02, 0.03, 0.06, 0.02, 0.03, 0.03, 2], phase: 0, progress: 0.25 },
])('keeps the actual dashed SVG pattern and phase while drawing and restores original styles on seeks: $dash / $offset', ({ dash, offset, expected, phase, progress }) => {
  const html: TeachingAnimationResource = { ...resource, version: 2, actionPolicy: 'authored-v1', layers: [], scene: {
    html: `<svg data-node="diagram" viewBox="0 0 200 100"><g data-node="normal" stroke-dasharray="${dash}" stroke-dashoffset="${offset}"><path data-node="stroke" d="M20 10V90" stroke="#243446" fill="none"/></g></svg>`, css: '' },
    beats: [{ ...resource.beats[0], poses: [], states: ['diagram', 'normal', 'stroke'].map((nodeId) => ({ nodeId })), actions: [
      { nodeId: 'normal', effect: 'draw', reason: '逐步画出辅助虚线', at: 0, durationMs: 1000 },
    ] }, { ...resource.beats[1], poses: [], states: ['diagram', 'normal', 'stroke'].map((nodeId) => ({ nodeId })) }],
  };
  const { container, rerender } = render(<TeachingAnimationPlayer resource={html} beatIndex={0} progress={0} eventDurationMs={1000} />);
  const shadow = container.querySelector('[data-animation-html-host]')!.shadowRoot!; const path = shadow.querySelector<SVGElement>('path')!;
  expect(path.closest('[stroke-dasharray]')!.getAttribute('stroke-dasharray')).toBe(dash);
  Object.defineProperty(path, 'getTotalLength', { value: () => 100 });
  // jsdom neither inherits SVG presentation nor invalidates shadow-root
  // computed-style caches. Supply the browser's original computed paint;
  // assertions below still exercise the real rendered DOM and media seeks.
  const computedStyle = globalThis.getComputedStyle;
  vi.spyOn(globalThis, 'getComputedStyle').mockImplementation((element, pseudo) => {
    const style = computedStyle(element, pseudo);
    return element === path ? new Proxy(style, { get: (target, property) => property === 'strokeDasharray' ? dash
      : property === 'strokeDashoffset' ? offset : Reflect.get(target, property, target) }) : style;
  });
  // Smoothstep is exactly 0.5 at the halfway frame. The quarter reveal uses
  // its corresponding media fraction, so expectations describe visible ink.
  const time = progress === 0.5 ? 0.5 : 0.3263518223330697;
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={0} progress={time} eventDurationMs={1000} />);
  const actual = path.style.strokeDasharray.split(/[\s,]+/).map(Number);
  expect(actual).toHaveLength(expected.length); actual.forEach((value, index) => expect(value).toBeCloseTo(expected[index]));
  expect(parseFloat(path.style.strokeDashoffset)).toBeCloseTo(phase); expect(actual.at(-1)).toBeGreaterThan(1);
  const paused = path.getAttribute('style');
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={0} progress={time} eventDurationMs={1000} />);
  expect(path.getAttribute('style')).toBe(paused);
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={1} progress={0} eventDurationMs={1000} />);
  expect(path.style.strokeDasharray).toBe(''); expect(path.style.strokeDashoffset).toBe(''); expect(path.hasAttribute('pathLength')).toBe(false);
  expect(path.closest('[stroke-dasharray]')!.getAttribute('stroke-dasharray')).toBe(dash);
  expect(path.closest('[stroke-dashoffset]')!.getAttribute('stroke-dashoffset')).toBe(offset);
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={0} progress={time} eventDurationMs={1000} />);
  const restored = path.style.strokeDasharray.split(/[\s,]+/).map(Number);
  restored.forEach((value, index) => expect(value).toBeCloseTo(expected[index])); expect(parseFloat(path.style.strokeDashoffset)).toBeCloseTo(phase);
});

it('highlights actual HTML ink and inline math without panel bars, hidden descendants or accumulated ancestor highlights', () => {
  const visible = ['panel', 'condition', 'formula', 'diagram', 'ray'].map((nodeId) => ({ nodeId }));
  const html: TeachingAnimationResource = { ...resource, version: 2, actionPolicy: 'authored-v1', layers: [], scene: {
    html: '<section data-node="panel"><p data-node="condition">条件 <strong>保持不变</strong>，再比较。</p><p data-node="future">后续结论</p><div data-node="formula" data-math="x^2+1"></div><svg data-node="diagram" viewBox="0 0 100 100"><path data-node="ray" d="M0 0L100 100" stroke="#243446"/></svg></section>',
    css: 'section{min-height:500px}span{font-size:40px}' },
    beats: [{ ...resource.beats[0], poses: [], states: visible, actions: [
      { nodeId: 'panel', effect: 'highlight', reason: '关注当前条件', at: 0, durationMs: 1000 },
      { nodeId: 'condition', effect: 'highlight', reason: '强调保持不变的条件', at: 0, durationMs: 300 },
      { nodeId: 'ray', effect: 'highlight', reason: '关注对应图形', at: 0, durationMs: 1000 },
    ] }, { ...resource.beats[1], poses: [], states: [...visible, { nodeId: 'future' }] },
    { ...resource.beats[1], id: 'hidden-parent', poses: [], states: [...visible.filter(({ nodeId }) => nodeId !== 'panel'), { nodeId: 'panel', visible: false }], actions: [
      { nodeId: 'condition', effect: 'highlight', reason: '条件提示', at: 0, durationMs: 300 },
    ] }] };
  const { container, rerender } = render(<TeachingAnimationPlayer resource={html} beatIndex={0} progress={0.5} eventDurationMs={1000} />);
  const shadow = container.querySelector('[data-animation-html-host]')!.shadowRoot!;
  const panel = shadow.querySelector<HTMLElement>('[data-node="panel"]')!;
  const condition = shadow.querySelector<HTMLElement>('[data-node="condition"]')!;
  const future = shadow.querySelector<HTMLElement>('[data-node="future"]')!;
  const math = shadow.querySelector<HTMLElement>('.katex')!;
  expect(condition.textContent).toBe('条件 保持不变，再比较。');
  expect(panel.style.boxShadow).toBe(''); expect(condition.style.boxShadow).toBe('');
  expect(condition.querySelectorAll('[data-animation-ink]')).toHaveLength(3);
  for (const ink of condition.querySelectorAll<HTMLElement>('[data-animation-ink]')) {
    expect(ink.getAttribute('data-animation-ink-highlight')).toBe('1');
    expect(ink.style.backgroundColor).toBe('rgba(200, 138, 37, 0.22)');
    expect(ink.style.getPropertyValue('all')).toBe('unset'); expect(ink.hasAttribute('data-node')).toBe(false);
  }
  expect(math.getAttribute('data-animation-ink-highlight')).toBe('0.5');
  expect(math.querySelector('[data-animation-ink]')).toBeNull();
  expect(future.getAttribute('aria-hidden')).toBe('true');
  expect(future.querySelector<HTMLElement>('[data-animation-ink]')!.style.backgroundColor).toBe('');
  expect(shadow.querySelector<SVGElement>('[data-node="ray"]')!.style.filter).toContain('drop-shadow');
  const paused = panel.innerHTML;
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={0} progress={0.5} eventDurationMs={1000} />);
  expect(panel.innerHTML).toBe(paused);
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={1} progress={0} eventDurationMs={1000} />);
  expect([...panel.querySelectorAll<HTMLElement>('[data-animation-ink],.katex')].every((ink) => ink.style.backgroundColor === '')).toBe(true);
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={2} progress={0.5} eventDurationMs={1000} />);
  expect(condition.querySelector<HTMLElement>('[data-animation-ink]')!.style.backgroundColor).toBe('');
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={0} progress={0.5} eventDurationMs={1000} />);
  expect([...condition.querySelectorAll<HTMLElement>('[data-animation-ink]')].every((ink) => ink.getAttribute('data-animation-ink-highlight') === '1'
    && ink.style.backgroundColor === 'rgba(200, 138, 37, 0.22)')).toBe(true);
  expect(math.getAttribute('data-animation-ink-highlight')).toBe('0.5');
  // The same scene can be reopened by a legacy resource; no host wrapping
  // or authored highlight remains in that policy's historical behavior.
  rerender(<TeachingAnimationPlayer resource={{ ...html, actionPolicy: undefined }} beatIndex={0} progress={0.5} eventDurationMs={1000} />);
  expect(shadow.querySelector('[data-animation-ink]')).toBeNull();
});


it('preserves CSS-computed SVG opacity across partial drawing and reverse seeks', () => {
  const html: TeachingAnimationResource = { ...resource, version: 2, actionPolicy: 'authored-v1', layers: [], scene: {
    html: '<svg viewBox="0 0 200 100" role="img" aria-label="关系"><path data-node="ink" class="ink" d="M0 0H100" fill="#123456" stroke="#123456" fill-opacity="0.2"/></svg>',
    css: '.ink{fill-opacity:0.6;stroke-opacity:0.4}' },
    beats: [{ ...resource.beats[0], poses: [], states: [{ nodeId: 'ink' }], actions: [{ nodeId: 'ink', effect: 'draw', reason: '逐步展示关系', at: 0, durationMs: 1000 }] }] };
  const { container, rerender } = render(<TeachingAnimationPlayer resource={html} beatIndex={0} progress={0} eventDurationMs={1000} />);
  const shape = container.querySelector('[data-animation-html-host]')!.shadowRoot!.querySelector<SVGElement>('path')!;
  const computedStyle = globalThis.getComputedStyle;
  vi.spyOn(globalThis, 'getComputedStyle').mockImplementation((element, pseudo) => {
    const style = computedStyle(element, pseudo);
    return element === shape ? new Proxy(style, { get: (target, property) => property === 'fillOpacity' ? '0.6' : Reflect.get(target, property, target) }) : style;
  });
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={0} progress={0.5} eventDurationMs={1000} />);
  expect(shape.style.fillOpacity).toBe('0.3'); expect(shape.getAttribute('fill-opacity')).toBe('0.2');
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={0} progress={1} eventDurationMs={1000} />);
  expect(shape.style.fillOpacity).toBe('');
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={0} progress={0.5} eventDurationMs={1000} />);
  expect(shape.style.fillOpacity).toBe('0.3');
});

it('caches authored layout across frames and invalidates it when the host container changes', () => {
  let resize = () => {};
  vi.stubGlobal('ResizeObserver', class { constructor(callback: () => void) { resize = callback; } observe() {} disconnect() {} });
  const html: TeachingAnimationResource = { ...resource, version: 2, layers: [], scene: {
    html: '<p data-node="source">实际值</p><p data-node="copy">实际值</p>', css: 'p{font-size:32px}' },
    beats: [{ ...resource.beats[0], poses: [], states: [{ nodeId: 'source' }] },
      { ...resource.beats[1], poses: [], states: [{ nodeId: 'source' }, { nodeId: 'copy', fromNodeId: 'source' }] }] };
  const { container, rerender } = render(<TeachingAnimationPlayer resource={html} beatIndex={0} progress={1} />);
  const host = container.querySelector<HTMLElement>('[data-animation-html-host]')!; const shadow = host.shadowRoot!;
  const bounds = (left: number) => ({ x: left, y: 0, left, top: 0, width: 100, height: 44, right: left + 100, bottom: 44 } as DOMRect);
  host.getBoundingClientRect = () => ({ ...bounds(0), width: 1000, height: 562.5 });
  // Isolate normal-flow origin reads from the independently tested diagnostic measurer.
  shadow.querySelector<HTMLElement>('[data-animation-scene]')!.getBoundingClientRect = () => ({ ...bounds(0), width: 0 });
  const original = shadow.querySelector<HTMLElement>('[data-node="source"]')!, copy = shadow.querySelector<HTMLElement>('[data-node="copy"]')!;
  original.getBoundingClientRect = vi.fn(() => bounds(0)); copy.getBoundingClientRect = vi.fn(() => bounds(200));
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={1} progress={0.5} />);
  expect(copy.style.transform).toBe('translate(-100px, 0px)');
  rerender(<TeachingAnimationPlayer resource={html} beatIndex={1} progress={0.75} />);
  expect(original.getBoundingClientRect).toHaveBeenCalledOnce(); expect(copy.getBoundingClientRect).toHaveBeenCalledOnce();
  copy.getBoundingClientRect = vi.fn(() => bounds(400));
  act(() => resize());
  expect(copy.getBoundingClientRect).toHaveBeenCalledOnce(); expect(copy.style.transform).toBe('translate(-100px, 0px)');
});
