import { describe, expect, it } from 'vitest';
import { compileTeachingAnimationHtmlScene, diagnoseTeachingAnimationHtmlScene, safeTeachingAnimationCss, sampleTeachingAnimationNodeStates, teachingAnimationHtmlFacts } from './html-scene';
import { animationManuscriptFingerprint, auditTeachingAnimationResource, parseTeachingAnimationResource } from './resource';
import { TEACHING_ANIMATION_ACTION_LIBRARY, type TeachingAnimationAction, type TeachingAnimationResource } from './types';
import { teachingAnimationSampleProgresses } from './frame';
import { TEACHING_ANIMATION_CSS_PROPERTIES, TEACHING_ANIMATION_EXECUTABLE_CAPABILITY_PROMPT, TEACHING_ANIMATION_HTML_TAGS, TEACHING_ANIMATION_SVG_TAGS, TEACHING_ANIMATION_VECTOR_NUMERIC_ATTRIBUTES } from './capabilities';

const narration = [{ id: 's', text: '先写条件。两边同除。得到结果。返回课件。' }];
const raw = () => ({ kind: 'teaching-animation', version: 2, id: 'html-equation', title: '等式变化', question: '为什么两边要同时除？', rationale: '显示同一个操作',
  visualIdea: '条件保留，当前等式在同一位置逐步替换', sourceBasis: ['两边同除非零数，等式成立'], manuscriptFingerprint: animationManuscriptFingerprint(narration), width: 1280, height: 720,
  scene: { html: '<section class="derivation"><p data-node="given">除数 2 不为零</p><div class="step" data-node="before" data-math="2(x+3)=14"></div><div class="step" data-node="after" data-math="x+3=7"></div></section>',
    css: '.derivation{display:grid;gap:24px;font-size:32px}.step{grid-area:2 / 1}' },
  beats: [{ id: 'given', speechId: 's', speechAnchor: { quote: '先写条件' }, goal: '建立条件', explanation: '除数不为零', durationMs: 1500, states: [{ nodeId: 'given' }, { nodeId: 'before' }] },
    { id: 'divide', speechId: 's', speechAnchor: { quote: '两边同除' }, endSpeechAnchor: { quote: '得到结果' }, goal: '同除', explanation: '两边同除2保持相等', durationMs: 1500, states: [{ nodeId: 'given' }, { nodeId: 'after', emphasis: true }] }],
  exit: { speechId: 's', speechAnchor: { quote: '返回课件' } } });

describe('passive HTML teaching scene', () => {
  it('compiles normal flow and stable math nodes while keeping v1 projection fields empty', () => {
    const resource = parseTeachingAnimationResource(raw(), narration)!;
    expect(resource).toMatchObject({ version: 2, layers: [], beats: [{ poses: [] }, { poses: [], endSpeechAnchor: { quote: '得到结果', occurrence: 0 } }] });
    expect(auditTeachingAnimationResource(resource)).toEqual([]);
    const scene = compileTeachingAnimationHtmlScene(resource.scene)!;
    expect(scene.nodeIds).toEqual(['given', 'before', 'after']);
    expect(scene.facts).toContainEqual({ nodeId: 'given', tag: 'p', text: '除数 2 不为零' });
    expect(scene.facts).toContainEqual({ nodeId: 'after', tag: 'div', text: '', math: 'x+3=7' });
    expect(parseTeachingAnimationResource(raw(), [{ id: 's', text: '其他讲稿' }])).toBeUndefined();
  });
  it('retains passive descendant formulas under their exact existing reveal owner without inventing nodes or changing TeX', () => {
    const scene = { html: '<p data-node="operation"><span data-math="x=4"></span><span data-math="x=4"/></p>', css: '' };
    const before = structuredClone(scene);
    const inherited = compileTeachingAnimationHtmlScene(scene)!;
    expect(inherited.nodeIds).toEqual(['operation']);
    expect(inherited.nodeDescendants.operation).toEqual([]);
    expect(inherited.facts).toEqual([{ nodeId: 'operation', tag: 'p', text: '', mathExpressions: ['x=4', 'x=4'] }]);
    expect(inherited.html).not.toContain('data-node="formula"');
    expect(compileTeachingAnimationHtmlScene(inherited)).toEqual(inherited);
    expect(scene).toEqual(before);
    const explicit = compileTeachingAnimationHtmlScene({ ...scene,
      html: '<p data-node="operation"><span data-node="formula" data-math="x=4"></span></p>' })!;
    expect(explicit.nodeIds).toEqual(['operation', 'formula']);
    expect(explicit.facts).toContainEqual({ nodeId: 'formula', tag: 'span', text: '', math: 'x=4' });
    expect(explicit.nodeDescendants.operation).toEqual(['formula']);
  });
  it('refuses an unowned formula or passive formula content that rendering would discard', () => {
    for (const html of ['<span data-math="x=4"></span>',
      '<p data-node="owner"><span data-math="x=4">不能被替换的条件</span></p>',
      '<p data-node="owner"><span data-math="x=4"><span data-node="condition">条件</span></span></p>']) {
      const scene = { html, css: '' }, before = structuredClone(scene);
      expect(compileTeachingAnimationHtmlScene(scene)).toBeUndefined();
      expect(diagnoseTeachingAnimationHtmlScene(scene).length).toBeGreaterThan(0);
      expect(scene).toEqual(before);
    }
  });
  it('keeps self-closing HTML formula and label nodes separate in the actual browser DOM', () => {
    const scene = { html: '<section><span data-node="equation" data-math="x=1"/><p data-node="condition">x≠0</p><div data-node="next"/><svg viewBox="0 0 20 20"><path data-node="line" d="M0 0H20" stroke="#123456"/></svg></section>', css: '' };
    const compiled = compileTeachingAnimationHtmlScene(scene)!;
    const host = document.createElement('div'); host.innerHTML = compiled.html;
    const equation = host.querySelector('[data-node="equation"]')!;
    expect(equation.children).toHaveLength(0);
    expect(equation.nextElementSibling?.getAttribute('data-node')).toBe('condition');
    equation.textContent = 'rendered equation'; // Formula rendering owns this node's contents.
    expect(host.querySelector('[data-node="condition"]')?.textContent).toBe('x≠0');
    expect(host.querySelector('[data-node="next"]')?.children).toHaveLength(0);
    expect(host.querySelector('[data-node="line"]')?.namespaceURI).toBe('http://www.w3.org/2000/svg');
    expect(compileTeachingAnimationHtmlScene(compiled)).toEqual(compiled);
    expect(compiled.facts).toContainEqual({ nodeId: 'condition', tag: 'p', text: 'x≠0' });
  });
  it('rejects executable HTML, external assets, unowned teaching text, and CSS that can bypass reveal or shrink text', () => {
    for (const html of ['<script data-node="x">alert(1)</script>', '<img data-node="x" src="https://example.com/a">', '<p onclick="alert(1)" data-node="x">条件</p>', '<p>提前显示结果</p>', '<iframe data-node="x"></iframe>', '<div data-node="x" style="position:fixed">x</div>'])
      expect(compileTeachingAnimationHtmlScene({ html, css: '' })).toBeUndefined();
    for (const css of ['.x{font-size:23px}', '.x{transform:scale(.5)}', '.x{position:absolute}', '.x{visibility:visible}', '.x{opacity:1}', '.x{display:contents}', '.x{animation:run 1s}', '.x{background:url(https://example.com/a)}', 'body::after{content:"答案"}', '@import "x";'])
      expect(safeTeachingAnimationCss(css), css).toBeUndefined();
    expect(safeTeachingAnimationCss('@media(max-width:900px){.derivation{grid-template-columns:1fr;font-size:24px}}')).toBeTruthy();
  });
  it('accepts the real first-draft formula grid with 112px equations and compact display line height unchanged', () => {
    const value = raw();
    value.scene.css = '.derivation{display:grid;justify-items:center;place-items:center;place-content:center;gap:24px}.step{grid-area:2 / 1;justify-self:center;place-self:center;font-size:82px;line-height:1.1}.eq-sign{font-size:82px;line-height:1}@media(min-width:1500px){.step{font-size:112px}.eq-sign{font-size:112px}}';
    expect(parseTeachingAnimationResource(value)?.scene?.css).toContain('font-size:112px');
    expect(diagnoseTeachingAnimationHtmlScene(value.scene)).toEqual([]);
  });
  it('bases responsive width on the available teaching area and keeps saved normalization idempotent', () => {
    const css = '.work{display:grid;grid-template-columns:1fr 1fr}@container(max-width:1000px){.work{grid-template-columns:1fr;font-size:24px}}';
    const compiled = safeTeachingAnimationCss(css)!;
    expect(compiled).toContain('@container (max-width:1000px)');
    expect(compiled).not.toContain('@media');
    expect(safeTeachingAnimationCss(compiled)).toBe(compiled);
    expect(safeTeachingAnimationCss('@media(max-width:1000px){.work{gap:24px}}')).toContain('@media (max-width:1000px)');
    expect(safeTeachingAnimationCss('@container(min-width:1200px){.work{gap:32px}}')).toContain('@container (min-width:1200px)');
    expect(compileTeachingAnimationHtmlScene({ ...raw().scene, css: '@container(min-width:1200px){}' })).toBeDefined();
    expect(safeTeachingAnimationCss('.work{container-type:inline-size}')).toBeTruthy();
    expect(safeTeachingAnimationCss('.work{container-type:size}')).toBeUndefined();
    expect(safeTeachingAnimationCss('@container(max-width:1000px){@media(max-width:900px){.work{gap:24px}}}')).toBeUndefined();
  });
  it('supports compound code selectors while diagnosing the actual clipping property instead of blaming the selector', () => {
    const scene = { html: '<pre class="code-box"><code><span class="line current" data-node="line">b.push(3);</span></code></pre>', css: 'pre.code-box{display:block;padding:18px 14px}.line.current{font-size:32px;line-height:1.35}' };
    expect(compileTeachingAnimationHtmlScene(scene)).toBeTruthy();
    expect(diagnoseTeachingAnimationHtmlScene({ ...scene, css: 'pre.code-box{overflow:hidden}' })[0]).toContain('不支持属性“overflow”');
    expect(diagnoseTeachingAnimationHtmlScene({ ...scene, css: '.line::after{color:red}' })[0]).toContain('选择器“.line::after”');
  });
  it('accepts standard border edge colors without discarding authored teaching facts or allowing external assets', () => {
    const original = raw();
    original.scene.css += '.step{border-left:4px solid #ddd;border-left-color:#2563eb;border-top-color:transparent;border-right-color:rgb(35,52,70);border-bottom-color:#c88a25}';
    const resource = parseTeachingAnimationResource(original, narration)!;
    expect(resource).toBeDefined();
    expect(resource.scene?.css).toContain('border-left-color:#2563eb');
    expect(teachingAnimationHtmlFacts(resource.scene)).toEqual(teachingAnimationHtmlFacts(raw().scene));
    expect(resource.beats).toEqual(parseTeachingAnimationResource(raw(), narration)!.beats);
    expect(safeTeachingAnimationCss('.step{border-left-color:url(https://example.com/a)}')).toBeUndefined();
  });
  it('accepts inert comments without changing teaching facts and still rejects unsafe resulting CSS tokens', () => {
    const original = raw();
    const commented = { ...original.scene, css: `/* mechanism */${original.scene.css}/* no independent animation */` };
    expect(compileTeachingAnimationHtmlScene(commented)).toEqual(compileTeachingAnimationHtmlScene(original.scene));
    expect(safeTeachingAnimationCss('.step{/* unfinished')).toBeUndefined();
    for (const css of ['.step{background:u/**/rl(https://example.com/a)}', '@im/**/port "x";', '.step{/* valid */opacity:0}', '.step{display:/**/none}', '.step{visibility:hidden}', '.step{stroke:url(#paint)}'])
      expect(safeTeachingAnimationCss(css), css).toBeUndefined();
  });
  it('qualifies actual SVG strokes with the same class cascade and inherited paint used by the browser', () => {
    const html = '<div class="frame"><svg viewBox="0 0 100 100"><g class="ink" data-node="route"><path class="wire" d="M0 0H100" fill="none" stroke="none"/></g></svg><p class="wire" data-node="caption">关系</p></div>';
    const css = '.ink{stroke:#123456;fill:none;stroke-width:3;stroke-linecap:round;stroke-linejoin:round}.wire{stroke:#456789}';
    expect(compileTeachingAnimationHtmlScene({ html, css })!.drawableNodeIds).toEqual(['route']);
    expect(compileTeachingAnimationHtmlScene({ html, css: '.ink{stroke:#123456}' })!.drawableNodeIds).toEqual([]); // child's explicit none wins inheritance
    const inherited = html.replace(' stroke="none"', '');
    expect(compileTeachingAnimationHtmlScene({ html: inherited, css: '.ink{stroke:#123456}' })!.drawableNodeIds).toEqual(['route']);
    expect(compileTeachingAnimationHtmlScene({ html: inherited, css: '.ink{stroke:#123456}.wire{stroke:none}' })!.drawableNodeIds).toEqual([]);
    expect(compileTeachingAnimationHtmlScene({ html, css: '.frame > svg .ink > path.wire{stroke:#123456}.wire{stroke:none}' })!.drawableNodeIds).toEqual(['route']);
    expect(compileTeachingAnimationHtmlScene({ html, css: '[data-node="route"] > path{stroke:#123456}.wire{stroke:none}' })!.drawableNodeIds).toEqual(['route']);
    expect(compileTeachingAnimationHtmlScene({ html: '<p class="ink" data-node="caption">关系</p>', css })!.drawableNodeIds).toEqual([]);
  });
  it('keeps attribute and safe CSS paint equivalent for executable draw actions without allowing hidden text or script', () => {
    const value = { ...raw(), actionPolicy: 'authored-v1' };
    value.beats[1].states = [{ nodeId: 'given' }, { nodeId: 'after' }];
    value.scene.html += '<svg viewBox="0 0 100 100"><path class="wire" data-node="route" d="M0 0H100" stroke="#123456" fill="none"/></svg>';
    Object.assign(value.beats[0], { states: [{ nodeId: 'given' }, { nodeId: 'before' }, { nodeId: 'route' }], actions: [{ nodeId: 'route', effect: 'draw', reason: '呈现实际关系', at: 0, durationMs: 300 }] });
    expect(parseTeachingAnimationResource(value)).toBeDefined();
    value.scene.html = value.scene.html.replace(' stroke="#123456" fill="none"', '');
    value.scene.css += '.wire{stroke:#123456;fill:none;stroke-width:3}';
    expect(parseTeachingAnimationResource(value)).toBeDefined();
    value.scene.css += '.wire{stroke:none}';
    expect(parseTeachingAnimationResource(value)).toBeUndefined();
    for (const css of ['.wire{stroke:javascript}', '.wire{stroke-width:abc}', '.wire{fill:external}', '.wire{stroke-linecap:triangle}'])
      expect(safeTeachingAnimationCss(css), css).toBeUndefined();
  });
  it('resolves responsive paint only at compatible viewport and container widths', () => {
    const html = '<svg viewBox="0 0 100 100"><path class="wire" data-node="route" d="M0 0H100"/></svg>';
    expect(compileTeachingAnimationHtmlScene({ html, css: '@container (min-width:1200px){.wire{stroke:#123456}}' })!.drawableNodeIds).toEqual(['route']);
    expect(compileTeachingAnimationHtmlScene({ html, css: '@media (min-width:900px){.wire{stroke:#123456}}@media (min-width:800px){.wire{stroke:none}}' })!.drawableNodeIds).toEqual([]);
    expect(compileTeachingAnimationHtmlScene({ html, css: '.wire{stroke:#123456}@container (max-width:900px){.wire{stroke:none}}' })!.drawableNodeIds).toEqual(['route']);
  });
  it('accepts passive dashed relationships in attributes or safe CSS without accepting an animation clock', () => {
    const html = '<svg viewBox="0 0 100 100"><path class="wire" data-node="route" d="M0 0H100" stroke="#123456" stroke-dasharray="8 6" stroke-dashoffset="2"/></svg>';
    const scene = compileTeachingAnimationHtmlScene({ html, css: '.wire{stroke-dasharray:8 6;stroke-dashoffset:-2}' })!;
    expect(scene.drawableNodeIds).toEqual(['route']);
    expect(scene.css).toContain('stroke-dasharray:8 6');
    expect(scene.html).toContain('stroke-dashoffset="2"');
    expect(safeTeachingAnimationCss('.wire{stroke-dasharray:none}')).toBeDefined();
    for (const css of ['.wire{stroke-dasharray:-8 6}', '.wire{stroke-dasharray:url(#line)}', '.wire{stroke-dashoffset:animation}', '.wire{stroke-dashoffset:20%}', '.wire{stroke-dashoffset:2;animation:run 1s}'])
      expect(safeTeachingAnimationCss(css), css).toBeUndefined();
  });
  it('accepts both standard quote forms of exact local node selectors without broadening attribute access', () => {
    expect(safeTeachingAnimationCss(`[data-node='label-battery'],[data-node="label-switch"]{font-size:28px}`)).toBeTruthy();
    for (const selector of [`[data-node='bad id']`, `[data-node='broken"]`, `[data-node^='label']`, `[href='external']`])
      expect(safeTeachingAnimationCss(`${selector}{font-size:28px}`), selector).toBeUndefined();
  });
  it('rejects long unsupported selectors promptly and excludes malformed combinators from executable paint', () => {
    const name = 'a'.repeat(8_000);
    expect(safeTeachingAnimationCss(`.${name}:hover{stroke:#123456}`)).toBeUndefined();
    expect(safeTeachingAnimationCss(`.${name}{stroke:#123456}`)).toBe(`.${name}{stroke:#123456}`);
    for (const selector of ['.wire >', '> .wire', '.wire >> path', '[data-node="wire"]path'])
      expect(safeTeachingAnimationCss(`${selector}{stroke:#123456}`), selector).toBeUndefined();
    const html = '<svg class="drawing" viewBox="0 0 100 100"><path data-node="wire" class="wire active" d="M0 0H100"/></svg>';
    expect(compileTeachingAnimationHtmlScene({ html, css: 'svg.drawing > path.wire.active[data-node="wire"]{stroke:#123456}' })?.drawableNodeIds).toEqual(['wire']);
  });
  it('reports actionable unsupported CSS, invalid values, small fonts and unsafe HTML using the executable parser', () => {
    const scene = raw().scene;
    expect(diagnoseTeachingAnimationHtmlScene({ ...scene, css: '.step{position:absolute}' })[0]).toContain('不支持属性“position”');
    expect(diagnoseTeachingAnimationHtmlScene({ ...scene, css: '.step{line-height:0.9}' })[0]).toContain('line-height值“0.9”非法');
    expect(diagnoseTeachingAnimationHtmlScene({ ...scene, css: '.step{font-size:23px}' })[0]).toContain('低于24px');
    expect(diagnoseTeachingAnimationHtmlScene({ ...scene, html: '<script data-node="x">alert(1)</script>' })[0]).toContain('不安全或不支持的节点“script”');
    expect(diagnoseTeachingAnimationHtmlScene({ ...scene, html: '<p data-node="x" onclick="alert(1)">条件</p>' })[0]).toContain('不安全或不支持属性“onclick”');
  });
  it('allows transparent SVG containers only when every visible leaf belongs to a controlled teaching node', () => {
    const scene = { html: '<aside><svg viewBox="0 0 1000 560"><defs><clipPath id="frame"><rect width="1000" height="560"/></clipPath></defs><g><path data-node="wire" d="M300 100H400" stroke="#1b263b"/></g><g data-node="source"><line x1="270" y1="230" x2="330" y2="230" stroke="#1b263b"/></g></svg></aside>', css: '' };
    const compiled = compileTeachingAnimationHtmlScene(scene)!;
    expect(compiled.nodeIds).toEqual(['wire', 'source']);
    expect(compiled.svgShapes).toHaveLength(2); expect(compiled.unownedSvgShapes).toEqual([]);
    expect(diagnoseTeachingAnimationHtmlScene(scene)).toEqual([]);
  });
  it('recovers only SVG ownership metadata for original facts while keeping execution strict and retaining unowned contact signatures', () => {
    const scene = { html: '<svg viewBox="0 0 1000 560"><g data-node="switch-arm"><line x1="400" y1="100" x2="514" y2="137" stroke="#1b263b"/></g><circle cx="520" cy="100" r="8" fill="#1b263b"/><circle cx="520" cy="100" r="8" fill="#1b263b"/></svg><p data-node="condition">开关闭合后形成通路</p>', css: '' };
    expect(compileTeachingAnimationHtmlScene(scene)).toBeUndefined();
    expect(teachingAnimationHtmlFacts(scene)).toBeUndefined();
    const recovered = compileTeachingAnimationHtmlScene(scene, undefined, { allowUnownedPassiveSvg: true })!;
    expect(recovered.facts).toEqual([{ nodeId: 'switch-arm', tag: 'g', text: '' }, { nodeId: 'condition', tag: 'p', text: '开关闭合后形成通路' }]);
    expect(teachingAnimationHtmlFacts(scene, { allowUnownedPassiveSvg: true })).toEqual(recovered.facts);
    expect(recovered.unownedSvgShapes).toHaveLength(2);
    expect(recovered.unownedSvgShapes[0]).toBe(recovered.unownedSvgShapes[1]);
    const repaired = { ...scene, html: scene.html.replace('<svg ', '<svg data-node="circuit" ') };
    const candidate = compileTeachingAnimationHtmlScene(repaired)!;
    expect(candidate.svgShapes).toEqual(recovered.svgShapes);
    expect(candidate.unownedSvgShapes).toEqual([]);
    expect(candidate.nodeDescendants.circuit).toEqual(['switch-arm']);
    expect(candidate.nodeOwnText.circuit).toBe('');
  });
  it('does not use fact recovery to admit scripts, external requests, illegal nodes or unowned teaching prose', () => {
    for (const html of ['<script data-node="x">alert(1)</script>', '<svg><image data-node="x" href="https://example.com/a"/></svg>', '<button data-node="x">执行</button>', '<p>未受控的结论</p><svg><path data-node="x" d="M0 0H100"/></svg>'])
      expect(teachingAnimationHtmlFacts({ html, css: '' }, { allowUnownedPassiveSvg: true }), html).toBeUndefined();
  });
  it('recovers exact unowned prose as evidence for an ownership repair while executable parsing stays strict', () => {
    const scene = { html: '<header>阶段一</header><p data-node="condition">保留条件</p><footer>阶段一</footer>', css: '' };
    expect(compileTeachingAnimationHtmlScene(scene)).toBeUndefined();
    const recovered = compileTeachingAnimationHtmlScene(scene, undefined, { allowUnownedTeachingText: true })!;
    expect(recovered.facts).toEqual([{ nodeId: 'condition', tag: 'p', text: '保留条件' }]);
    expect(recovered.unownedTeachingText).toEqual(['阶段一', '阶段一']);
    for (const html of ['<script>阶段一</script>', '<svg><text>阶段一</text></svg>', '<p onclick="run()">阶段一</p>', '<img src="https://example.com/a"/>'])
      expect(compileTeachingAnimationHtmlScene({ html, css: '' }, undefined, { allowUnownedTeachingText: true, allowUnownedPassiveSvg: true }), html).toBeUndefined();
  });
  it('rejects mixed legacy content instead of silently dropping its artwork or motion', () => {
    expect(parseTeachingAnimationResource({ ...raw(), layers: [{ id: 'unprojected-art' }] })).toBeUndefined();
    const mixedBeat = raw();
    Object.assign(mixedBeat.beats[0], { poses: [{ layerId: 'unprojected-art', x: 10, y: 20 }] });
    expect(parseTeachingAnimationResource(mixedBeat)).toBeUndefined();
    const mixedKeyframe = raw();
    Object.assign(mixedKeyframe.beats[0], { keyframes: [{ at: 0.5, states: [], poses: [{ layerId: 'unprojected-art', x: 10, y: 20 }] }] });
    expect(parseTeachingAnimationResource(mixedKeyframe)).toBeUndefined();
    const canonical = parseTeachingAnimationResource(raw())!;
    expect(parseTeachingAnimationResource(canonical)).toEqual(canonical);
  });
  it('hides a replaced value before revealing its successor and reverse-seeks to the exact earlier state', () => {
    const resource = parseTeachingAnimationResource(raw())!;
    expect(sampleTeachingAnimationNodeStates(resource, 0, 1).has('after')).toBe(false);
    const midway = sampleTeachingAnimationNodeStates(resource, 1, 0.5);
    expect(midway.get('before')).toMatchObject({ opacity: 0, visible: false });
    expect(midway.get('after')).toMatchObject({ opacity: 0.5, visible: true, emphasis: true });
    sampleTeachingAnimationNodeStates(resource, 1, 1);
    expect(sampleTeachingAnimationNodeStates(resource, 1, 0.5)).toEqual(midway);
    expect(sampleTeachingAnimationNodeStates(resource, 0, 1).get('before')?.opacity).toBe(1);
  });
  it('keeps path references real and rejects missing paths, duplicate nodes and text tracers', () => {
    const value = raw();
    value.scene.html += '<svg data-node="diagram" viewBox="0 0 200 200"><path id="return" d="M0 0H100V100" stroke="#243446" fill="none"/><circle data-node="actor" cx="0" cy="0" r="5" fill="#c88a25"/></svg>';
    const candidate = JSON.parse(JSON.stringify(value));
    candidate.beats[1].states.push({ nodeId: 'diagram' }, { nodeId: 'actor', trace: { pathId: 'return' } });
    expect(parseTeachingAnimationResource(candidate)).toBeTruthy();
    candidate.beats[1].states.at(-1).trace.pathId = 'invented'; expect(parseTeachingAnimationResource(candidate)).toBeUndefined();
    candidate.beats[1].states.at(-1).trace.pathId = 'return'; candidate.beats[1].states.at(-1).nodeId = 'after'; expect(parseTeachingAnimationResource(candidate)).toBeUndefined();
    expect(compileTeachingAnimationHtmlScene({ ...value.scene, html: value.scene.html + '<p data-node="given">重复ID</p>' })).toBeUndefined();
  });
  it('validates correspondence origins, SVG-only rotation and path ownership without discarding authored states', () => {
    const value = JSON.parse(JSON.stringify(raw()));
    value.scene.html += '<svg data-node="art" viewBox="0 0 100 100"><g data-node="switch"><path d="M10 30H90" stroke="#243446"/></g></svg>';
    value.beats[1].states.push({ nodeId: 'art' }, { nodeId: 'switch', rotate: -30, rotateOrigin: { x: 10, y: 30 } });
    value.beats[1].states.find((state: { nodeId: string }) => state.nodeId === 'after').fromNodeId = 'before';
    const parsed = parseTeachingAnimationResource(value)!;
    expect(parsed.beats[1].states).toContainEqual({ nodeId: 'after', emphasis: true, fromNodeId: 'before' });
    expect(parsed.beats[1].states).toContainEqual({ nodeId: 'switch', rotate: -30, rotateOrigin: { x: 10, y: 30 } });
    value.beats[1].states.at(-1).rotateOrigin.x = Number.NaN; expect(parseTeachingAnimationResource(value)).toBeUndefined(); value.beats[1].states.at(-1).rotateOrigin.x = 10;
    value.beats[1].states.at(-1).nodeId = 'given'; expect(parseTeachingAnimationResource(value)).toBeUndefined();
    value.beats[1].states.at(-1).nodeId = 'switch'; value.beats[1].states[1].fromNodeId = 'invented'; expect(parseTeachingAnimationResource(value)).toBeUndefined();
  });
});

describe('model-selected authored action policy', () => {
  const authored = (actions: TeachingAnimationAction[] = []): TeachingAnimationResource => ({
    ...parseTeachingAnimationResource(raw())!, actionPolicy: 'authored-v1',
    scene: { html: '<section><p data-node="source">un</p><p data-node="token">un</p><p data-node="later">belie</p><svg data-node="art" viewBox="0 0 200 100"><path data-node="line" id="route" d="M0 0H100" stroke="#123456" fill="none"/><g data-node="hinge"><line x1="0" y1="0" x2="80" y2="0" stroke="#123456"/></g><circle data-node="dot" cx="0" cy="0" r="5" fill="#123456"/></svg></section>', css: 'section{display:grid;gap:24px}p{font-size:32px}' },
    beats: [{ ...parseTeachingAnimationResource(raw())!.beats[0], states: ['source', 'token', 'art', 'line', 'hinge', 'dot'].map((nodeId) => ({ nodeId })), actions },
      { ...parseTeachingAnimationResource(raw())!.beats[1], states: ['source', 'token', 'later', 'art', 'line', 'hinge', 'dot'].map((nodeId) => ({ nodeId })) }],
  });
  const action = (effect: 'appear' | 'fade' | 'pop' | 'highlight', at = 0): TeachingAnimationAction => ({ nodeId: 'token', effect, reason: '让学生识别当前新增的token', at, durationMs: effect === 'appear' ? 0 : 300 });
  it('shares the exact primitive vocabulary and preserves an explicit no-action resource', () => {
    expect(TEACHING_ANIMATION_ACTION_LIBRARY.map(({ effect }) => effect)).toEqual(['appear', 'fade', 'pop', 'draw', 'highlight', 'move', 'rotate', 'trace']);
    const r = parseTeachingAnimationResource(authored())!;
    expect(r.actionPolicy).toBe('authored-v1');
    for (const progress of [0, 0.01, 0.5, 1]) {
      const states = sampleTeachingAnimationNodeStates(r, 0, progress, 12000);
      expect(states.get('token')).toEqual({ nodeId: 'token', visible: true, opacity: 1, draw: 1 });
      expect(states.has('later')).toBe(false);
    }
    expect(parseTeachingAnimationResource(r)).toEqual(r);
  });
  it('samples a short pop at absolute media time without shrinking type or stretching across long speech', () => {
    const r = authored([action('pop')]);
    expect(sampleTeachingAnimationNodeStates(r, 0, 0, 10000).get('token')).toMatchObject({ opacity: 1, offsetY: 0 });
    const mid = sampleTeachingAnimationNodeStates(r, 0, 0.015, 10000).get('token');
    expect(mid?.offsetY).toBeCloseTo(-6);
    expect(sampleTeachingAnimationNodeStates(r, 0, 0.031, 10000).get('token')?.offsetY).toBeCloseTo(0);
    sampleTeachingAnimationNodeStates(r, 1, 1, 10000);
    expect(sampleTeachingAnimationNodeStates(r, 0, 0.015, 10000).get('token')).toEqual(mid);
    expect(sampleTeachingAnimationNodeStates(r, 0, 0.015, 10000).get('token')).toEqual(mid); // paused frame
    expect(teachingAnimationSampleProgresses(r.beats[0], 10000)).toContain(0.015);
  });
  it('reveals delayed entrances exactly, resolves short events, and holds light emphasis only for its event', () => {
    const appear = authored([action('appear', 0.4)]);
    expect(sampleTeachingAnimationNodeStates(appear, 0, 0.399, 10000).get('token')?.visible).toBe(false);
    expect(sampleTeachingAnimationNodeStates(appear, 0, 0.4, 10000).get('token')).toMatchObject({ visible: true, opacity: 1 });
    expect(sampleTeachingAnimationNodeStates(authored([action('appear')]), 0, 0).get('token')?.visible).toBe(true);
    const fade = authored([action('fade')]);
    expect(sampleTeachingAnimationNodeStates(fade, 0, 0.5, 100).get('token')?.opacity).toBeCloseTo(0.5);
    expect(sampleTeachingAnimationNodeStates(fade, 0, 1, 100).get('token')?.opacity).toBe(1);
    const highlighted = authored([action('highlight')]);
    expect(sampleTeachingAnimationNodeStates(highlighted, 0, 0.5, 10000).get('token')).toMatchObject({ highlight: 1 });
    expect(sampleTeachingAnimationNodeStates(highlighted, 1, 0).get('token')?.highlight).toBeUndefined();
  });
  it('keeps authored compositions discrete instead of adding an implicit crossfade or reveal', () => {
    const r = authored();
    r.beats[0].keyframes = [{ at: 0, poses: [], states: [{ nodeId: 'source' }] }, { at: 0.5, poses: [], states: [{ nodeId: 'token' }] }];
    expect(sampleTeachingAnimationNodeStates(r, 0, 0.499).has('token')).toBe(false);
    expect(sampleTeachingAnimationNodeStates(r, 0, 0.5).get('token')?.opacity).toBe(1);
    expect(sampleTeachingAnimationNodeStates(r, 0, 0.999).has('source')).toBe(false);
    expect(sampleTeachingAnimationNodeStates(r, 0, 1).has('source')).toBe(true);
    r.beats[0].keyframes.shift();
    expect(parseTeachingAnimationResource(r)).toBeUndefined();
  });
  it('allows a selected short exit without erasing retained evidence or resurrecting the temporary object', () => {
    const r = authored([{ nodeId: 'token', effect: 'fade', direction: 'out', reason: '撤去临时支架并保留来源', at: 0.25, durationMs: 300 }]);
    r.beats[0].keyframes = [{ at: 0, poses: [], states: r.beats[0].states }];
    r.beats[0].states = r.beats[0].states!.filter((state) => state.nodeId !== 'token');
    expect(parseTeachingAnimationResource(r)).toBeDefined();
    expect(sampleTeachingAnimationNodeStates(r, 0, 0.249, 10000).get('token')?.opacity).toBe(1);
    const midway = sampleTeachingAnimationNodeStates(r, 0, 0.265, 10000);
    expect(midway.get('token')?.opacity).toBeCloseTo(0.5);
    expect(midway.get('source')?.opacity).toBe(1);
    expect(sampleTeachingAnimationNodeStates(r, 0, 0.5, 10000).get('token')).toMatchObject({ visible: false, opacity: 0 });
    expect(sampleTeachingAnimationNodeStates(r, 0, 1, 10000).has('token')).toBe(false);
    expect(sampleTeachingAnimationNodeStates(r, 0, 0.265, 10000)).toEqual(midway);
    const bad = structuredClone(r); bad.beats[0].states!.push({ nodeId: 'token' });
    expect(parseTeachingAnimationResource(bad)).toBeUndefined();
    delete r.beats[0].keyframes;
    expect(parseTeachingAnimationResource(r)).toBeUndefined();
  });
  it('executes only selected physical primitives and retains completed SVG geometry in later events', () => {
    const r = authored([
      { nodeId: 'token', effect: 'move', reason: '对应来源', at: 0, durationMs: 300, fromNodeId: 'source' },
      { nodeId: 'line', effect: 'draw', reason: '建立真实连接', at: 0, durationMs: 300 },
      { nodeId: 'hinge', effect: 'rotate', reason: '绕触点闭合', at: 0, durationMs: 300, from: 0, to: 90, origin: { x: 0, y: 0 } },
      { nodeId: 'dot', effect: 'trace', reason: '循真实路径运行', at: 0, durationMs: 300, pathId: 'route' },
    ]);
    expect(parseTeachingAnimationResource(r)).toBeDefined();
    const middle = sampleTeachingAnimationNodeStates(r, 0, 0.015, 10000);
    expect(middle.get('token')).toMatchObject({ fromNodeId: 'source', motionProgress: 0.5, opacity: 1 });
    expect(middle.get('line')?.draw).toBeCloseTo(0.5);
    expect(middle.get('hinge')).toMatchObject({ rotate: 45, rotateOrigin: { x: 0, y: 0 } });
    expect(middle.get('dot')?.traceProgress).toBeCloseTo(0.5);
    const next = sampleTeachingAnimationNodeStates(r, 1, 0, 10000);
    expect(next.get('hinge')?.rotate).toBe(90); expect(next.get('dot')?.traceProgress).toBe(1);
    expect(next.get('token')?.fromNodeId).toBeUndefined();
  });
  it('strictly rejects unknown, contradictory, missing-target and unowned timing instructions', () => {
    for (const change of [
      (r: TeachingAnimationResource) => { r.actionPolicy = 'other' as 'authored-v1'; },
      (r: TeachingAnimationResource) => { r.beats[0].actions![0].effect = 'bounce' as 'pop'; },
      (r: TeachingAnimationResource) => { r.beats[0].actions![0].nodeId = 'missing'; },
      (r: TeachingAnimationResource) => { r.beats[0].actions![0].nodeId = 'later'; },
      (r: TeachingAnimationResource) => { r.beats[0].actions![0].reason = ''; },
      (r: TeachingAnimationResource) => { r.beats[0].actions![0].at = 1; },
      (r: TeachingAnimationResource) => { r.beats[0].actions![0].durationMs = 10000; },
      (r: TeachingAnimationResource) => { r.beats[0].actions!.push(action('fade')); },
      (r: TeachingAnimationResource) => { r.beats[0].states![0].emphasis = true; },
      (r: TeachingAnimationResource) => { delete r.actionPolicy; },
    ]) { const r = authored([action('pop')]); change(r); expect(parseTeachingAnimationResource(r)).toBeUndefined(); }
    expect(parseTeachingAnimationResource(authored([{ ...action('pop'), effect: 'draw' }]))).toBeUndefined();
    expect(parseTeachingAnimationResource(authored([{ ...action('pop'), effect: 'draw', nodeId: 'dot' }]))).toBeUndefined();
    expect(parseTeachingAnimationResource(authored([{ ...action('pop'), effect: 'move', fromNodeId: 'later' }]))).toBeUndefined();
    expect(parseTeachingAnimationResource(authored([{ ...action('pop'), effect: 'rotate', from: 0, to: 90 }]))).toBeUndefined();
    expect(parseTeachingAnimationResource(authored([{ ...action('pop'), nodeId: 'dot', effect: 'trace', pathId: 'missing' }]))).toBeUndefined();
  });
});


it('uses passive accessibility and CSS opacity without changing safe reveal ownership', () => {
  const html = '<svg role="img" aria-label="真实反馈关系" viewBox="0 0 100 100"><g class="ink" data-node="route"><path class="wire" d="M0 0H100" fill="none" stroke="#123456" stroke-opacity="0"/></g></svg>';
  const value = compileTeachingAnimationHtmlScene({ html, css: '.ink{fill-opacity:25%;stroke-opacity:0}.wire{stroke-opacity:0.6}' })!;
  expect(value.html).toContain('role="img"'); expect(value.html).toContain('aria-label="真实反馈关系"');
  expect(value.drawableNodeIds).toEqual(['route']);
  expect(compileTeachingAnimationHtmlScene({ html, css: '.ink{stroke-opacity:1}' })!.drawableNodeIds).toEqual([]);
  expect(compileTeachingAnimationHtmlScene({ html, css: '.wire{stroke-opacity:0.5;stroke-width:0}' })!.drawableNodeIds).toEqual([]);
  expect(compileTeachingAnimationHtmlScene({ html, css: '.wire{stroke-opacity:0}' })!.drawableNodeIds).toEqual([]);
  for (const css of ['.wire{stroke-opacity:1.1}', '.wire{fill-opacity:101%}', '.wire{stroke-opacity:-0.1}'])
    expect(compileTeachingAnimationHtmlScene({ html, css })).toBeUndefined();
  expect(compileTeachingAnimationHtmlScene({ html: html.replace('role="img"', 'role="button"'), css: '' })).toBeUndefined();
  expect(compileTeachingAnimationHtmlScene({ html: html.replace('role="img"', 'onclick="alert(1)"'), css: '' })).toBeUndefined();
});


describe('deterministic passive scene compilation', () => {
  it('decodes named, numeric and whitespace entities once with browser-equivalent facts and serialization', () => {
    const html = '<section> &nbsp; <p data-node="facts" aria-label="A &amp; B">A&nbsp;B &le; 3 &times; 2 &amp;lt;tag&amp;gt; &#x1F9EA; &#128; &unknown;</p></section>';
    const first = compileTeachingAnimationHtmlScene({ html, css: 'p{font-size:32px}' })!;
    expect(first).toBeDefined();
    expect(first.facts[0].text).toBe('A\u00a0B ≤ 3 × 2 &lt;tag&gt; 🧪 € &unknown;');
    expect(first.html).toContain('aria-label="A &amp; B"');
    expect(first.html).toContain('&amp;lt;tag&amp;gt;');
    expect(first.html).toContain('&amp;unknown;');
    expect(compileTeachingAnimationHtmlScene(first)?.facts).toEqual(first.facts);
    expect(compileTeachingAnimationHtmlScene(first)?.html).toBe(first.html);
  });

  it('retains exact pre/code newlines and decoded comparison operators without interpreting them as markup', () => {
    const scene = compileTeachingAnimationHtmlScene({ html: '<pre><code data-node="code">if (x &lt; 3) {\n  total += x;\n} // A &amp; B</code></pre>', css: 'pre{font-size:32px;white-space:pre-wrap}' })!;
    expect(scene.facts[0].text).toBe('if (x < 3) {\n  total += x;\n} // A & B');
    expect(scene.html).toContain('x &lt; 3');
    expect(compileTeachingAnimationHtmlScene(scene)?.facts).toEqual(scene.facts);
  });

  it('matches browser code whitespace for literal CRLF and encoded carriage returns', () => {
    const scene = compileTeachingAnimationHtmlScene({ html: '<pre data-node="code">first\r\nsecond\rthird&#13;fourth</pre>', css: 'pre{font-size:32px}' })!;
    const element = new DOMParser().parseFromString(scene.html, 'text/html').querySelector('[data-node="code"]')!;
    expect(scene.facts[0].text).toBe('first\nsecond\nthird\rfourth');
    expect(element.textContent).toBe(scene.facts[0].text);
    expect(compileTeachingAnimationHtmlScene(scene)?.facts).toEqual(scene.facts);
  });

  it('supports passive table layout and inherited typography without reducing explicit font floors', () => {
    const css = '.scene{font-size:32px;line-height:1.4}table{display:table;table-layout:fixed;border-spacing:12px 8px}thead{display:table-header-group}tbody{display:table-row-group}td{display:table-cell;font-size:inherit;line-height:inherit;vertical-align:middle}';
    const html = '<section class="scene"><table><thead><tr><th data-node="heading" colspan="2">条件</th></tr></thead><tbody><tr><td data-node="value">非零</td><td data-node="unit">米</td></tr></tbody></table></section>';
    expect(compileTeachingAnimationHtmlScene({ html, css })).toMatchObject({ css });
    expect(safeTeachingAnimationCss('p{font-size:inherit;line-height:normal}')).toBeTruthy();
    for (const invalid of ['p{font-size:23px}', 'p{font-size:smaller}', 'p{font:12px serif}', 'p{overflow:hidden}', 'p{display:none}', 'p{opacity:0}']) expect(safeTeachingAnimationCss(invalid)).toBeUndefined();
  });

  it('allows safe SVG accessibility entity values and continues to reject executable attributes', () => {
    const scene = { html: '<svg data-node="evidence" viewBox="0 0 100 100" role="img" aria-label="A &amp; B"><path d="M0 0L80 80" stroke="#123456" aria-label="条件 &gt; 0"/></svg>', css: '' };
    expect(compileTeachingAnimationHtmlScene(scene)).toBeDefined();
    expect(compileTeachingAnimationHtmlScene({ ...scene, html: scene.html.replace('role="img"', 'onload="run()"') })).toBeUndefined();
    expect(compileTeachingAnimationHtmlScene({ ...scene, html: scene.html.replace('0 0 100 100', '0 0 0 100') })).toBeUndefined();
  });

  it('describes the exact parser allowlists in the new author contract', () => {
    for (const name of [...TEACHING_ANIMATION_HTML_TAGS, ...TEACHING_ANIMATION_SVG_TAGS, ...TEACHING_ANIMATION_CSS_PROPERTIES, ...TEACHING_ANIMATION_VECTOR_NUMERIC_ATTRIBUTES])
      expect(TEACHING_ANIMATION_EXECUTABLE_CAPABILITY_PROMPT).toContain(name);
    expect(TEACHING_ANIMATION_EXECUTABLE_CAPABILITY_PROMPT).toContain('24..256px or inherit');
  });
});
