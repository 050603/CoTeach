import { insertInteractiveHeadMarkup } from '@openmaic/generation/interactive-html';

// A small-screen stylesheet may hide a whole scale while leaving its marks
// visible. Probe only width-based CSS, never reveal a state-controlled layer,
// change a coordinate or infer a missing value. Roll back a crowded layout.
const responsiveLabels = `<script data-maic-scale-layout>
(function(){
  const style = 'data-maic-scale-size';
  const number = /^[-+−]?(?:[0-9]+(?:[.,][0-9]+)?|[.,][0-9]+)%?$/;
  function layout(svg, rules) {
    const labels = Array.from(svg.querySelectorAll('text'));
    if (labels.length > 96 || labels.length < 3) return;
    const restore = function(){
      labels.forEach(el => {
        if (!el.hasAttribute(style)) return;
        el.style.removeProperty('font-size');
        el.style.removeProperty('display');
        el.removeAttribute(style);
      });
    };
    restore();
    if (!rules.length || !svg.getBoundingClientRect().width) return;
    const hidden = labels.filter(el => getComputedStyle(el).display === 'none'
      && !el.closest('[hidden],[aria-hidden="true"],[data-for-value],[display="none"],[role="button"]')
      && !el.style.display && !el.style.fontSize && !el.childElementCount
      && rules.some(rule => el.matches(rule.selectorText)));
    const values = hidden.map(el => el.textContent.trim());
    if (new Set(values.filter(v => number.test(v))).size < 3
        || values.some(v => !number.test(v) && !/^[a-zA-Z]$/.test(v))) return;
    // Only the responsive display rule can be the cause. A second hiding
    // condition, including one on an ancestor, disqualifies the entire group.
    const inline = rules.map(r => r.style.cssText);
    try {
      rules.forEach(r => r.style.removeProperty('display'));
      if (hidden.some(el => !el.getBoundingClientRect().height || getComputedStyle(el).visibility !== 'visible')) return;
    } finally {
      rules.forEach((r,i) => { r.style.cssText = inline[i]; });
    }
    const box = svg.getBoundingClientRect();
    const sizes = hidden.map(el => parseFloat(getComputedStyle(el).fontSize));
    const scale = svg.getScreenCTM();
    if (!scale) return;
    const factor = Math.hypot(scale.c,scale.d);
    if (!factor) return;
    const base = hidden.map(el => el.getAttribute('style'));
    for (const target of [12, 10, 0]) {
      hidden.forEach((el,i) => {
        el.style.setProperty('display','inline','important');
        el.style.setProperty('font-size', Math.max(sizes[i],target / factor) + 'px');
      });
      const rects = labels.map(el => el.getBoundingClientRect());
      const fits = hidden.every(el => {
        const r = rects[labels.indexOf(el)];
        return r.height && r.left >= box.left && r.right <= box.right && r.top >= box.top && r.bottom <= box.bottom
          && !rects.some(t => r !== t && t.width && t.height && r.right > t.left && t.right > r.left && r.bottom > t.top && t.bottom > r.top);
      });
      if (fits) {
        hidden.forEach(el => el.setAttribute(style,''));
        return;
      }
    }
    hidden.forEach((el,i) => base[i] === null ? el.removeAttribute('style') : el.setAttribute('style',base[i]));
  }
  // Captions obscured by a later group of marks may move vertically into
  // adjacent free space. Never move the marks, embedded labels or axes.
  function placeCaptions(svg) {
    if (!svg.querySelector('g[data-maic-target]') || svg.querySelector('image,use,foreignObject,path,polygon,polyline')) return;
    const texts = Array.from(svg.querySelectorAll('text'));
    const marks = Array.from(svg.querySelectorAll('circle,rect,line,ellipse'));
    if (texts.length > 40 || marks.length > 160) return;
    const bounds = svg.getBoundingClientRect();
    const overlap = (a,b,gap) => a.left < b.right+gap && a.right+gap > b.left && a.top < b.bottom+gap && a.bottom+gap > b.top;
    const obstacles = marks.map(m => m.getBoundingClientRect());
    for (const text of texts) {
      if (text.parentNode !== svg || text.childElementCount || text.hasAttribute('transform') || text.hasAttribute('dy')
        || text.hasAttribute('data-value') || text.hasAttribute('data-maic-target')
        || getComputedStyle(text).textAnchor !== 'start' || !text.getBoundingClientRect().width) continue;
      const a = text.getBoundingClientRect();
      const hit = marks.filter((m,i) => m.closest('g[data-maic-target]') && (text.compareDocumentPosition(m) & 4)
        && m.tagName !== 'line' && overlap(a,obstacles[i],0));
      if (hit.length < 2 || !hit.every(m => m.closest('g[data-maic-target]') === hit[0].closest('g[data-maic-target]'))) continue;
      const other = obstacles.concat(texts.filter(x=>x!==text).map(x=>x.getBoundingClientRect()));
      const matrix = text.getScreenCTM();
      if (!matrix || matrix.b || matrix.c || matrix.d <= 0) continue;
      for (const step of [-1,1,-1.5,1.5,-2,2,-2.5,2.5]) {
        const delta = step*a.height;
        if (a.top + delta < bounds.top || a.bottom + delta > bounds.bottom) continue;
        const candidate = {left:a.left,right:a.right,top:a.top+delta,bottom:a.bottom+delta};
        if (other.some(r => overlap(candidate,r,Math.max(3,a.height*.2)))) continue;
        text.setAttribute('dy', String(delta / matrix.d));
        break;
      }
    }
  }
  // A read-only figure can reserve too little margin for edge captions.
  // Zoom the entire coordinate system out uniformly, with a strict bound.
  // This preserves relationships and leaves pointer/drag surfaces alone.
  const fitted = new WeakMap();
  function fitFrame(svg) {
    if (fitted.get(svg) === svg.getAttribute('viewBox')) return;
    if (svg.getAttribute('role') !== 'img' || !svg.hasAttribute('viewBox')
      || svg.querySelector('[tabindex],[role="button"],a,foreignObject,svg,animate,animateTransform')
      || svg.closest('button,a,[tabindex]')) return;
    const matrix = svg.getScreenCTM(), box = svg.getBoundingClientRect();
    if (!matrix || matrix.b || matrix.c || matrix.a <= 0 || matrix.d <= 0 || box.width < 120) return;
    const texts = Array.from(svg.querySelectorAll('text'));
    if (texts.length > 80) return;
    let pad = 0;
    for (const text of texts) {
      const r = text.getBoundingClientRect();
      if (!r.width || !r.height || getComputedStyle(text).visibility !== 'visible') continue;
      pad = Math.max(pad, (box.left-r.left)/box.width, (r.right-box.right)/box.width,
        (box.top-r.top)/box.height, (r.bottom-box.bottom)/box.height);
    }
    if (pad < .002 || pad > .15) return;
    const v = svg.viewBox.baseVal;
    if (!v.width || !v.height) return;
    pad += .012;
    const frame = [v.x-v.width*pad,v.y-v.height*pad,v.width*(1+pad*2),v.height*(1+pad*2)].join(' ');
    fitted.set(svg,frame);
    svg.setAttribute('viewBox',frame);
  }
  function update(){
    const rules = [];
    for (const tag of document.querySelectorAll('style')) {
      if (!tag.sheet || tag.sheet.disabled) continue;
      for (const media of tag.sheet.cssRules) {
        if (!(media instanceof CSSMediaRule) || !/^\\(max-width:\\s*[.0-9]+(?:px|em|rem)\\)$/.test(media.conditionText)
            || !matchMedia(media.conditionText).matches) continue;
        for (const r of media.cssRules) {
          if (r instanceof CSSStyleRule && r.style.display === 'none' && /^[ .#,_a-zA-Z0-9>-]+$/.test(r.selectorText)) rules.push(r);
        }
      }
    }
    for (const svg of document.querySelectorAll('[data-maic-model] svg')) {
      layout(svg,rules);
      placeCaptions(svg);
      fitFrame(svg);
    }
  }
  let pending = false;
  function queue(){
    if (pending) return;
    pending = true;
    queueMicrotask(function(){pending = false; update()});
  }
  document.addEventListener('DOMContentLoaded',function(){
    queue();
    window.addEventListener('load',queue,{once:true});
    if (document.fonts) document.fonts.ready.then(queue);
    document.querySelectorAll('[data-maic-model]').forEach(el => {
      new MutationObserver(queue).observe(el,{childList:true,subtree:true});
      if (window.ResizeObserver) new ResizeObserver(queue).observe(el);
    });
    window.addEventListener('resize',queue);
  },{once:true});
})();
</script>`;

export function withResponsiveDiagramLabels(html: string) {
  const responsive = /@media\s*\(max-width:/i.test(html) && /display\s*:\s*none/i.test(html);
  if ((!responsive && !html.includes('data-maic-target')) || !html.includes('data-maic-model')
    || !/<svg\b/i.test(html) || html.includes('data-maic-scale-layout')) return html;
  return insertInteractiveHeadMarkup(html, responsiveLabels);
}
