/**
 * Align a discrete SVG pointer to the tick for the displayed value. Never
 * invent an angle range, interpolate between ticks or change the reading.
 * Runs in the same sandbox in the player and in the browser audit.
 */
export function interactiveScaleMarkup(html: string): string {
  const marked = /\bdata-maic-gauge\s*=/i.test(html);
  const mirroredDial = /<tspan\b[^>]*\bdata-maic-bind\s*=/i.test(html) && /<circle\b/i.test(html) && /<output\b/i.test(html);
  if (!/<line\b/i.test(html) || !(marked || mirroredDial)) return '';
  return String.raw`<script data-iframe-scales>
(function () {
  function number(text) {
    return text && /^[-+]?(?:\d+\.?\d*|\.\d+)$/.test(text.trim()) ? Number(text) : NaN;
  }
  function attr(el, name) { return number(el.getAttribute(name)); }
  function children(el, selector) { return Array.from(el.children).filter(n => n.matches(selector)); }
  function plain(el) {
    return !el.children.length && !el.hasAttribute('transform') && getComputedStyle(el).transform === 'none'
      && !el.getAnimations().length;
  }
  function reading(id, legacy) {
    if (!id) return;
    const el = document.getElementById(id);
    if (!el || !el.matches(legacy ? 'output' : 'output,span') || el.children.length
      || el.closest('[data-maic-bind], [contenteditable], [hidden], button, label, form, [role=textbox]')
      || document.querySelectorAll('#' + CSS.escape(id)).length !== 1) return;
    const rect = el.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2 || getComputedStyle(el).visibility !== 'visible'
      || (el.checkVisibility && !el.checkVisibility({ opacityProperty: true }))) return;
    return number(el.textContent);
  }
  function vector(x, y) { return { x, y, length: Math.hypot(x, y) }; }
  function point(line, x, y) { return vector(attr(line, 'x1') - x, attr(line, 'y1') - y); }

  // Older bound illustrations may carry no gauge attributes. Only accept
  // an isolated concentric dial with a pivot, an arc, individually labelled
  // radial marks and exactly one sibling mirror with the dial's own unit.
  function legacyScale(group, x, y) {
    if (group.querySelector('[data-maic-pointer], [data-maic-tick]')) return;
    const circles = children(group, 'circle'), paths = children(group, 'path'), texts = children(group, 'text');
    if (circles.length !== 2 || paths.length !== 2 || group.children.length !== 5 + texts.length
      || !Array.from(group.children).every(plain)
      || !circles.every(c => attr(c, 'cx') === x && attr(c, 'cy') === y)) return;
    const [hub, rim] = circles.map(c => attr(c, 'r')).sort((a, b) => a - b);
    if (!(hub > 0 && hub < rim / 4)) return;
    const labels = texts.filter(t => Number.isFinite(number(t.textContent)));
    const caption = texts.find(t => !labels.includes(t));
    if (labels.length < 3 || labels.length > 32 || labels.length + 1 !== texts.length) return;
    const parent = group.parentElement;
    if (!parent || parent.querySelectorAll(':scope > g:has(> circle):has(> line)').length !== 1) return;
    const mirrors = parent.querySelectorAll(':scope > text > tspan[data-maic-bind]');
    if (mirrors.length !== 1) return;
    const mirror = mirrors[0], unit = mirror.nextElementSibling;
    if (!unit || !unit.matches('tspan') || unit.childElementCount || !unit.textContent.trim() || mirror.childElementCount
      || caption.textContent.trim().split(/\s+/).at(-1) !== unit.textContent.trim()) return;
    const value = reading(mirror.getAttribute('data-maic-bind'), true);
    if (!Number.isFinite(value) || value !== number(mirror.textContent)) return;
    const arc = paths.find(p => /^\s*M[^a-zA-Z]+A[^a-zA-Z]+$/.test(p.getAttribute('d')));
    if (!arc) return;
    const ends = arc.getAttribute('d').trim().slice(1).split('A').map(s => s.trim().split(/[,\s]+/).map(number));
    if (ends[0].length !== 2 || ends[1].length !== 7 || !ends.flat().every(Number.isFinite)) return;
    const marks = paths.find(p => p !== arc).getAttribute('d')?.trim().split('M');
    if (!marks || marks.shift() !== '' || marks.length !== labels.length) return;
    const ticks = [];
    for (const [i, mark] of marks.entries()) {
      const parts = /^\s*([-+.\d]+)[,\s]+([-+.\d]+)\s*([LHV])\s*([-+.\d]+)(?:[,\s]+([-+.\d]+))?\s*$/.exec(mark);
      if (!parts || (parts[3] === 'L') !== Boolean(parts[5])) return;
      const a = number(parts[1]), b = number(parts[2]);
      if ((i === 0 && (a !== ends[0][0] || b !== ends[0][1]))
        || (i === labels.length - 1 && (a !== ends[1][5] || b !== ends[1][6]))) return;
      const outer = vector(a - x, b - y);
      const inner = vector((parts[3] === 'V' ? a : number(parts[4])) - x,
        (parts[3] === 'H' ? b : number(parts[5] || parts[4])) - y);
      const label = labels[i], anchor = vector(attr(label, 'x') - x, attr(label, 'y') - y);
      const aligned = p => (p.x * outer.x + p.y * outer.y) / (p.length * outer.length) > 0.978;
      if (!(outer.length <= rim && outer.length > rim / 2 && inner.length > hub && inner.length < outer.length
        && anchor.length > outer.length && aligned(anchor) && aligned(inner))) return;
      ticks.push([number(label.textContent), outer]);
    }
    const direction = Math.sign(ticks[1][0] - ticks[0][0]);
    if (!ticks.slice(1).every(([n], i) => Math.sign(n - ticks[i][0]) === direction)) return;
    return { value, ticks };
  }

  function sync(group) {
    const legacy = !group.hasAttribute('data-maic-gauge');
    const pointers = children(group, legacy ? 'line' : 'line[data-maic-pointer]');
    if (pointers.length !== 1 || !plain(pointers[0])) return;
    const pointer = pointers[0], x = attr(pointer, 'x1'), y = attr(pointer, 'y1');
    const dx = attr(pointer, 'x2') - x, dy = attr(pointer, 'y2') - y, length = Math.hypot(dx, dy);
    if (!Number.isFinite(length) || !length) return;
    let scale;
    if (legacy) scale = legacyScale(group, x, y);
    else {
      const marks = children(group, 'line[data-maic-tick]');
      if (marks.length < 2 || !marks.every(plain)) return;
      scale = { value: reading(group.getAttribute('data-maic-gauge'), false),
        ticks: marks.map(m => [attr(m, 'data-maic-tick'), point(m, x, y)]) };
    }
    if (!scale || !Number.isFinite(scale.value)) return;
    const byValue = new Map(scale.ticks);
    if (byValue.size !== scale.ticks.length || scale.ticks.some(([n, v]) =>
      !Number.isFinite(n) || !Number.isFinite(v.length) || v.length <= 0)) return;
    const tick = byValue.get(scale.value);
    if (!tick) return;
    const tx = tick.x * length / tick.length, ty = tick.y * length / tick.length;
    if (Math.abs(tx - dx) < 0.0001 && Math.abs(ty - dy) < 0.0001) return;
    pointer.setAttribute('x2', (x + tx).toFixed(6));
    pointer.setAttribute('y2', (y + ty).toFixed(6));
  }
  function start() {
    const refresh = () => {
      const groups = document.querySelectorAll('svg g[data-maic-gauge],svg g:has(> circle):has(> path):has(> line)');
      groups.forEach(sync);
    };
    refresh();
    new MutationObserver(refresh).observe(document.body, { subtree: true, childList: true, characterData: true,
      attributes: true, attributeFilter: ['id','data-maic-gauge','data-maic-bind','data-maic-tick','x1','y1','x2','y2','hidden'] });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
</script>`;
}
