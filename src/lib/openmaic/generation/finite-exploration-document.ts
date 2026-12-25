import type { ChoiceContent, ChoiceSelector } from './finite-exploration';
import { instrumentDiagram } from './finite-instruments';

const escape = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;');

// No generated script or expression is evaluated. Every change, including
// remote restoration, selects one complete row by its adopted value.
function playback(alignReadouts: boolean, calibrated: boolean, layers: boolean) {
  return `(function () {
  const config = JSON.parse(document.getElementById('widget-config').textContent);
  const select = document.querySelector('select[data-sync]');
  const history = document.querySelector('input[data-previous]');
  const states = new Map(config.states.map(row => [row.value, row]));
  const pair = row => row ? row.label + ' → ' + row.reading : '—';
  let current, previous;
  function render(value, before) {
    const next = states.get(String(value));
    if (!next) { select.value = current.value; return; }
    if (before !== undefined) previous = states.get(before);
    else if (current !== next) previous = current;
    current = next;
    select.value = current.value;
    history.value = previous ? previous.value : '';
    document.querySelectorAll('[data-value]').forEach(el => {
      el.textContent = el.dataset.value === 'input' ? current.label : current.reading;
    });
    document.querySelector('[data-before]').textContent = pair(previous);
    document.querySelector('[data-current]').textContent = pair(current);${layers ? `
    document.querySelectorAll('g[data-for-value]').forEach(layer => {
      if (layer.dataset.forValue === current.value) layer.removeAttribute('display');
      else layer.setAttribute('display', 'none');
    });` : ''}${calibrated ? `
    document.querySelector('[data-needle]').setAttribute('transform', 'rotate(' + current.angle + ')');
    for (const [name, row] of [['before', previous], ['current', current]]) {
      const bar = document.querySelector('[data-bar="' + name + '"]');
      if (!bar) continue;
      bar.hidden = !row;
      bar.style.setProperty('--level', (row?.level ?? 0) + '%');
    }` : ''}
    document.querySelector('[data-maic-feedback]').textContent = previous ? current.explanation : config.observation;
  }
  const reset = () => render(config.initialValue, '');
  reset();${alignReadouts ? fitReadouts : ''}
  for (const event of ['input', 'change']) select.addEventListener(event, () => render(select.value));
  document.querySelector('[data-activity-reset]').addEventListener('click', reset);
  window.addEventListener('sync-apply', e => render(select.value, e.detail?.[history.dataset.sync]?.value));
  window.addEventListener('message', e => {
    if (e.source !== window.parent || !e.data) return;
    const { type, target, state, content } = e.data;
    if (type === 'SET_WIDGET_STATE') {
      const choice = state?.[select.id] ?? state?.value;
      if (choice != null) render(choice.value ?? choice);
      return;
    }
    if (typeof target !== 'string') return;
    let element;
    try { element = document.querySelector(target); } catch { return; }
    if (!element) return;
    if (type === 'HIGHLIGHT_ELEMENT' || type === 'REVEAL_ELEMENT') {
      element.scrollIntoView({block:'nearest'});
      element.animate([{outline:'3px solid #008678'},{outline:'3px solid transparent'}], 1800);
    } else if (type === 'ANNOTATE_ELEMENT' && typeof content === 'string') {
      const note = document.createElement('aside');
      note.textContent = content;
      document.body.append(note);
      const rect = element.getBoundingClientRect();
      note.style.left = Math.max(0, Math.min(rect.left, innerWidth - note.offsetWidth)) + 'px';
      note.style.top = Math.max(0, Math.min(rect.bottom, innerHeight - note.offsetHeight)) + 'px';
      setTimeout(() => note.remove(), 3500);
    }
  });
})();`;
}

// Only for generated finite diagrams. A readout and its caption can be
// left-aligned directly below a shape. If another label intrudes, shift the
// pair together within that same shape's width. Never move a mark or scale.
const fitReadouts = `
  function placeLabels() {
    const svg = document.querySelector('[data-maic-model] svg');
    if (!svg || !svg.getBoundingClientRect().width || svg.querySelector('g,[transform],tspan')) return;
    const texts = Array.from(svg.querySelectorAll('text'));
    if (texts.length > 40) return;
    const original = new Map(texts.map(t => [t, t.getAttribute('x')]));
    const shapes = Array.from(svg.querySelectorAll('rect,circle,ellipse')).map(t => t.getBBox());
    for (const value of texts.filter(t => t.hasAttribute('data-value'))) {
      const caption = value.previousElementSibling;
      if (!original.has(caption) || !original.get(value) || original.get(value) !== original.get(caption)) continue;
      const items = [caption, value];
      if (items.some(t => t.hasAttribute('dx') || getComputedStyle(t).textAnchor !== 'start')) continue;
      const boxes = items.map(t => t.getBBox());
      const [a, b] = boxes;
      if (!a.width || !b.width || a.y + a.height > b.y || b.y - a.y > a.height * 2.5) continue;
      const anchors = shapes.filter(s => Math.abs(s.x - a.x) < 1 && s.y + s.height < a.y
        && a.y - s.y - s.height < a.height * 2);
      if (anchors.length !== 1) continue;
      const other = texts.filter(t => !items.includes(t)).map(t => t.getBBox());
      const gap = Math.max(2, a.height / 6);
      const blocked = (box, x, rect) => box.y < rect.y + rect.height && box.y + box.height > rect.y
        && x < rect.x + rect.width + gap && x + box.width + gap > rect.x;
      const hits = other.filter(rect => boxes.some(box => blocked(box, box.x, rect)));
      if (!hits.length || hits.some(rect => rect.x >= a.x)) continue;
      const x = Math.max(...hits.map(rect => rect.x + rect.width)) + gap;
      const edge = Math.min(anchors[0].x + anchors[0].width, svg.viewBox.baseVal.x + svg.viewBox.baseVal.width);
      if (boxes.some(box => x + box.width > edge || [...other, ...shapes].some(rect => blocked(box, x, rect)))) continue;
      const lines = Array.from(svg.querySelectorAll('path,line,polyline,polygon'));
      if (lines.length > 32 || lines.some(line => {
        const filled = getComputedStyle(line).fill !== 'none';
        return boxes.some(box => {
          for (let col = 0; col <= 18; col++) {
            for (let row = 0; row <= 10; row++) {
              const pt = new DOMPoint(x + box.width * col / 18, box.y + box.height * row / 10);
              if (line.isPointInStroke(pt) || (filled && line.isPointInFill(pt))) return true;
            }
          }
          return false;
        });
      })) continue;
      items.forEach(t => t.setAttribute('x', String(x)));
    }
  }
  placeLabels();
`;

const style = `
*{box-sizing:border-box}
body{margin:0;background:#f8fafc;color:#182f47;font:17px/1.55 system-ui,sans-serif;overflow-wrap:anywhere}
main{max-width:1240px;margin:auto;padding:clamp(14px,2.5vw,32px)}
h1{margin:0 0 1em;font-size:clamp(20px,2.1vw,26px);line-height:1.35}
[data-maic-workspace]{display:flex;flex-wrap:wrap;gap:16px}
section{min-width:0;padding:clamp(14px,2vw,24px);border:1px solid #d8e3eb;border-radius:16px;background:white}
[data-maic-model]{flex:4 1 440px;align-self:stretch;display:grid;align-items:center}
[data-maic-panel]{flex:3 1 340px}
svg{width:100%;height:auto;max-height:440px;display:block}
label,dt{font-size:16px;color:#45617a}
select,button{font:inherit;border:1px solid #97afc0;border-radius:8px;background:white;color:inherit;min-height:46px;padding:6px 14px;cursor:pointer}
select{display:block;width:100%;margin:6px 0 14px}
:focus-visible{outline:3px solid #1484cc;outline-offset:3px}
output{display:block;font-size:32px;font-weight:650;color:#006f66}
dl{margin:14px 0;padding:12px 0;border-block:1px solid #dae5ee}
dl>div{display:flex;flex-wrap:wrap;justify-content:space-between;gap:4px 12px}
dd{margin:0;font-variant-numeric:tabular-nums}
dl>div+div{margin-top:6px;font-weight:650}
p{margin:0}
footer{display:flex;flex-wrap:wrap;gap:12px;justify-content:flex-end;margin-top:16px}
[data-activity-complete],aside{background:#006f66;color:white;border-color:#006f66}
aside{position:fixed;max-width:min(100%,24em);padding:8px 14px;pointer-events:none;border-radius:6px}
@media(max-width:640px){main{padding:12px}h1{margin-bottom:12px}section{padding:12px}}
`;

const projectionStyle = `
main{display:flex;flex-direction:column;max-width:1680px;min-height:100svh;padding:clamp(16px,2.2vw,36px)}
body main h1{margin:0 0 clamp(16px,3svh,28px);font-weight:650}
/* The player supplies a higher-specificity wrapping flex layout for
   unstructured workspaces. This compiler owns both grid tracks. */
[data-maic-workspace]{flex:1;display:grid!important;align-items:stretch!important;grid-template-columns:minmax(0,1.68fr) minmax(320px,1fr);gap:clamp(12px,1.6vw,24px)}
[data-maic-workspace]>[data-maic-model]{display:flex;flex-direction:column;align-items:stretch;gap:12px}
[data-maic-workspace]>[data-maic-panel]{display:flex;flex-direction:column;justify-content:space-between;padding:clamp(16px,2.1vw,32px);gap:16px}
[data-figure]{position:relative;flex:1;min-height:clamp(240px,min(32vw,52svh),540px);background:#f5f9ff;border-radius:12px}
[data-figure]>div{position:absolute;inset:0}
[data-figure] div{height:100%}
[data-figure] svg{width:100%;height:100%;max-height:none;padding:8px}
[data-maic-feedback]{min-height:calc(2lh + 24px);display:grid;align-items:center;padding:12px 16px;background:#e9f3ff;color:#133e76;border-radius:10px;font-size:clamp(16px,1.45vw,21px);line-height:1.6}
[data-maic-panel] label,[data-maic-panel] [data-reading]{color:#193961;font-size:clamp(18px,1.6vw,24px);font-weight:600}
[data-maic-panel] label select{font-size:1.2em;font-weight:600;margin:10px 0 0;padding:8px 14px;min-height:50px}
[data-maic-panel] [aria-live]{display:flex;flex-direction:column;flex:1;justify-content:space-evenly;gap:16px}
main [data-maic-panel]:has(input[data-previous]) output[data-value=reading]{line-height:1.25;font-size:clamp(36px,4vw,64px);margin-top:4px}
dl{display:grid;gap:16px;margin:0;padding:20px 0 0;border-bottom:none}
dl>div{align-items:center;font-size:clamp(17px,1.65vw,24px);gap:8px}
dt{font-size:clamp(16px,1.45vw,20px)}
dl>div+div{margin:0}
[data-bar]{width:100%;height:8px;background:#edf2f9;border-radius:4px}
[data-bar]:before{content:"";display:block;height:100%;width:var(--level);border-radius:inherit;background:#8ba6c8}
[data-bar=current]:before{background:#1964db}
footer{margin:0;gap:12px}
footer button{min-height:48px;font-weight:600}
footer>*{flex:1}
footer>*:last-child{flex:1.7}
footer div button{width:100%}
@media(min-width:801px) and (max-height:650px){
  main{padding:12px 20px}body main h1{margin-bottom:12px;font-size:24px}
  [data-maic-workspace]>[data-maic-panel]{padding:16px;gap:12px}
  [data-maic-panel] [aria-live],dl{gap:12px}dl{padding-top:12px}
  [data-maic-feedback]{min-height:calc(2lh + 16px);font-size:16px;padding:8px 12px}
  main [data-maic-panel]:has(input[data-previous]) output[data-value=reading]{font-size:36px}
}
@media(max-width:800px){
  main{padding:12px}
  [data-maic-workspace]{grid-template-columns:100%;grid-template-rows:1fr auto}
  [data-maic-workspace]>[data-maic-model]{padding:8px;gap:8px}
  [data-figure]{min-height:clamp(180px,55vw,420px)}
  [data-figure] svg{padding:0}
  [data-maic-feedback]{min-height:calc(2lh + 16px);padding:8px 12px;font-size:15px}
  [data-maic-workspace]>[data-maic-panel]{padding:14px;gap:12px}
  [data-maic-panel] [aria-live],dl{gap:12px}
  [data-maic-panel] label,[data-reading]{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
  [data-maic-panel] label select{width:auto;max-width:100%;min-width:45%;min-height:44px;margin:0;font-size:18px}
  main [data-maic-panel]:has(input[data-previous]) output[data-value=reading]{font-size:30px;margin:0}
  dl{padding-top:12px}
}
@media(max-width:400px) and (max-height:720px){
  main{padding:8px}body main h1{font-size:19px;margin-bottom:8px}
  [data-maic-workspace]>[data-maic-panel]{padding:10px;gap:8px}
  [data-maic-panel] [aria-live],dl{gap:8px}
  [data-figure]{min-height:51vw}
  [data-maic-feedback]{font-size:14px}
}
`;

export function finiteExplorationDocument(control: ChoiceSelector, data: ChoiceContent, alignReadouts = false, instruments = false) {
  const instrument = instruments ? instrumentDiagram(data) : undefined;
  const scale = instrument?.scale;
  const peak = scale && Math.min(...scale.numbers) >= 0 ? Math.max(...scale.numbers) : 0;
  const states = control.options.map(option => {
    const index = data.states.findIndex(row => row.value === option.value);
    return {
      ...data.states[index], label: option.label,
      ...(scale ? { angle: scale.angles[index], level: peak ? 100 * scale.numbers[index] / peak : undefined } : {}),
    };
  });
  const config = JSON.stringify({ type: 'simulation', initialValue: control.initialValue, observation: data.observation, states }).replaceAll('<', '\\u003c');
  const targetIds = Object.keys(data.targets);
  let historyId = control.id + '-previous';
  while (targetIds.includes(historyId)) historyId += '-previous';
  // Direct targets own the real element. Multiple names for one region
  // remain visible, measurable wrappers instead of empty placeholder ids.
  function bind(role: ChoiceContent['targets'][string], element: string) {
    const ids = targetIds.filter(id => data.targets[id] === role && id !== control.id);
    if (role !== 'control' && ids.length) {
      const id = escape(ids.shift()!);
      element = element.replace(/^<\w+/, tag => tag + ' id="' + id + '"');
    }
    return ids.reduce((body, id) => `<div id="${escape(id)}">${body}</div>`, element);
  }
  const choices = states.map(row => `<option value="${escape(row.value)}">${escape(row.label)}</option>`).join('');
  const id = escape(control.id);
  const model = bind('model', '<div>' + (instrument?.diagram ?? data.diagram) + '</div>');
  const feedback = bind('feedback', '<p data-maic-feedback' + (instruments ? ' aria-live="polite"' : '') + '></p>');
  const footer = `<footer>${bind('reset', `<button type="button" data-activity-reset>${escape(data.resetLabel)}</button>`)}
${bind('complete', `<button type="button" data-activity-complete>${escape(data.completeLabel)}</button>`)}</footer>`;
  const bar = (name: string) => peak ? `<span data-bar="${name}" aria-hidden="true"></span>` : '';
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>${style}${instruments ? projectionStyle : ''}</style></head><body><main>
<h1>${escape(data.instruction)}</h1>
<div data-maic-workspace><section data-maic-model>${instruments ? '<div data-figure>' + model + '</div>' + feedback : model}</section>
<section data-maic-panel>
${bind('control', `<label>${escape(control.label)}<select id="${id}" data-sync="${id}">${choices}</select></label>`)}
<input type="hidden" data-previous data-sync="${escape(historyId)}">
<div aria-live="polite">
${bind('reading', `<div${instruments ? ' data-reading' : ''}>${escape(data.readingLabel)}<output data-value="reading"></output></div>`)}
${bind('comparison', `<dl><div><dt>${escape(data.previousLabel)}</dt><dd data-before></dd>${bar('before')}</div>
<div><dt>${escape(data.currentLabel)}</dt><dd data-current></dd>${bar('current')}</div></dl>`)}
${instruments ? '' : feedback}
</div>${instruments ? footer : ''}</section></div>
${instruments ? '' : footer}
</main><script type="application/json" id="widget-config">${config}</script><script>${playback(alignReadouts, Boolean(instrument), instruments && data.diagram.includes('data-for-value='))}</script></body></html>`;
}
