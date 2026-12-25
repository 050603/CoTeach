import { insertInteractiveHeadMarkup } from '@openmaic/generation/interactive-html';

// A marker's location alone does not tell us the intended direction. Only
// mirror a conventional tip when the local caption independently confirms it.
// Keep the authored path, reference point, geometry and lesson state intact.
const graphicIntegrity = String.raw`<script data-maic-graphic-integrity>
(() => {
  const corrected = 'data-maic-arrow-correction', review = 'data-maic-arrow-review';
  const sheet = document.createElement('style');

  // Recognize a single symmetric triangle or chevron, not a symbol or drawing.
  function arrow(marker) {
    if (!(marker instanceof SVGMarkerElement) || marker.getAttribute('orient') !== 'auto'
        || marker.childElementCount !== 1 || marker.viewBox.baseVal.x || marker.viewBox.baseVal.y) return;
    const shape = marker.firstElementChild;
    if (!shape.matches('path,polygon,polyline') || shape.childElementCount || shape.hasAttribute('transform')) return;
    const css = getComputedStyle(shape);
    if (css.transform !== 'none' || css.rotate !== 'none' || css.translate !== 'none'
        || (css.scale !== 'none' && !marker.hasAttribute(corrected))) return;
    const raw = shape.getAttribute(shape.matches('path') ? 'd' : 'points') || '';
    if (shape.matches('path') && !/^\s*M[\d.,\s]+(?:L[\d.,\s]+){0,2}[zZ]?\s*$/.test(raw)) return;
    const numbers = raw.match(/\d*\.?\d+/g);
    if (numbers?.length !== 6 || /[-+]/.test(raw) || !numbers.every(n => Number.isFinite(+n))) return;
    const [x,a,tip,b,base,c] = numbers.map(Number);
    const w = Math.abs(x-tip), h = Math.abs(a-c);
    if (base !== x || !w || !h || a+c !== 2*b || w/h < .6 || w/h > 1.8) return;
    const ref = marker.refX.baseVal.value;
    if (!marker.hasAttribute('refX') || marker.refY.baseVal.value !== b ||
        Math.abs(ref-tip) >= w/2 || ref < Math.min(x,tip) || ref > Math.max(x,tip)) return;
    return { direction: Math.sign(tip-x), ref };
  }

  function caption(line) {
    const group = line.parentElement;
    const owner = group.matches('g[marker-start],g[marker-end]')
      && [...group.children].every(el => el.matches('line,path,polyline,title'))
      ? group : line;
    const text = [line, owner].flatMap(el => [
      el.getAttribute('aria-label'), el.querySelector(':scope > title')?.textContent
    ]);
    // Only a nearby caption of a common, explicitly marked group can
    // substitute for a label on the geometry itself.
    if (owner !== line) {
      const box = owner.getBoundingClientRect();
      for (const el of [owner.previousElementSibling, owner.nextElementSibling]) {
        if (!el?.matches('text') || getComputedStyle(el).visibility !== 'visible') continue;
        const r = el.getBoundingClientRect(), margin = r.height * 2;
        if (margin && r.left <= box.right + margin && r.right >= box.left - margin
            && r.top <= box.bottom + margin && r.bottom >= box.top - margin) text.push(el.textContent);
      }
    }
    const label = text.join(' ');
    if (/[?？不勿非否]|反向|相反|错误|\b(?:not|reverse|never|opposite)\b/i.test(label)) return 0;
    const left = /右[侧边]?(?:向|往|到|至|→)左|\bright\s+to\s+left\b/i.test(label);
    const right = /左[侧边]?(?:向|往|到|至|→)右|\bleft\s+to\s+right\b/i.test(label);
    return left === right ? 0 : left ? -1 : 1;
  }

  function confirmed(line, direction) {
    if (!(line instanceof SVGGeometryElement) || !line.matches('line,path,polyline')
        || [...line.children].some(el => !el.matches('title'))) return false;
    const matrix = line.getScreenCTM();
    if (!matrix || matrix.a <= 0 || matrix.d <= 0 || matrix.b || matrix.c) return false;
    const length = line.getTotalLength();
    if (!length) return false;
    const start = line.getPointAtLength(0), end = line.getPointAtLength(length);
    // A leftward straight segment rotates an already left-facing end
    // (or right-facing start) a second time. Never infer the intent of arcs.
    return start.y === end.y && start.x - end.x === length && caption(line) === direction;
  }

  function inspect() {
    const markers = document.querySelectorAll('svg marker[id]');
    if (!markers.length && !sheet.textContent) return;
    const refs = new Map();
    const shapes = document.querySelectorAll('svg :is(line,path,polyline,polygon,circle,ellipse,rect,use)');
    if (markers.length <= 64 && shapes.length <= 512) {
      for (const shape of shapes) {
        const style = getComputedStyle(shape);
        const ends = ['start','mid','end'].filter(side => style.getPropertyValue('marker-'+side) !== 'none');
        for (const side of ends) {
          const id = /^url\(["']?#([^"')]+)["']?\)$/.exec(style.getPropertyValue('marker-'+side))?.[1];
          if (!id) continue;
          if (!refs.has(id)) refs.set(id, []);
          refs.get(id).push({side, shape, single: ends.length === 1});
        }
      }
    }
    let rules = '';
    for (const marker of markers) {
      const uses = refs.get(marker.id);
      let fix, check;
      if (uses?.length && document.querySelectorAll('#'+CSS.escape(marker.id)).length === 1) {
        const tip = arrow(marker);
        const side = uses[0].side;
        if (tip && uses.every(u => u.single && u.side === side) && tip.direction === (side === 'start' ? 1 : -1)) {
          if (side !== 'mid' && uses.every(u => confirmed(u.shape, tip.direction))) {
            fix = side;
            // Reflect about the anchor. The tip stays the same distance
            // from the endpoint even when refX is not the tip itself.
            const selector = 'marker#'+CSS.escape(marker.id)+'['+corrected+']';
            rules += selector+'{overflow:visible}'+selector+' > *{scale:-1 1;transform-origin:'+tip.ref+'px 0;transform-box:view-box}';
          } else check = side;
        }
      }
      for (const [attr, value] of [[corrected, fix], [review, check]]) {
        if (!value) marker.removeAttribute(attr);
        else if (marker.getAttribute(attr) !== value) marker.setAttribute(attr, value);
      }
    }
    if (sheet.textContent !== rules) sheet.textContent = rules;
    if (rules && !sheet.isConnected) document.head.append(sheet);
    if (!rules && sheet.isConnected) sheet.remove();
  }

  new MutationObserver(inspect).observe(document, {
    subtree:true, childList:true, characterData:true, attributes:true,
    attributeFilter:['id','class','style','transform','orient','refX','refY','points','d',
      'x1','x2','y1','y2','marker-start','marker-end','marker-mid','aria-label']
  });
})();
</script>`;

export function withGraphicIntegrity(html: string): string {
  if (html.includes('data-maic-graphic-integrity') || !/\bmarker(?:\b|Start|End|Mid)/i.test(html)) return html;
  return insertInteractiveHeadMarkup(html, graphicIntegrity);
}
