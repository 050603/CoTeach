/** The renderer and browser audit share the same opt-in layout. Flex wrapping
 * uses the actual available width, including when embedded in a narrow pane. */
const workspace = '[data-maic-workspace]:not([hidden]):has(> [data-maic-model]:first-child + [data-maic-panel]:last-child)';
const layout = `<style data-iframe-workspace>
  ${workspace} {
    display: flex;
    flex-flow: row wrap;
    align-items: flex-start;
    gap: 16px;
  }
  ${workspace} > [data-maic-model],
  ${workspace} > [data-maic-panel] {
    box-sizing: border-box;
    min-width: 0;
    max-width: 100%;
    margin: 0;
  }
  ${workspace} > [data-maic-model] { flex: 4 1 min(100%, 440px); }
  ${workspace} > [data-maic-panel] { flex: 3 1 min(100%, 340px); }
  ${workspace} > [data-maic-panel] :is(input, select, button) { box-sizing: border-box; max-width: 100%; }
</style>`;

// Earlier explorations can dedicate a full row each to a scalable SVG, its
// input and its mirrored reading. Only reflow that unambiguous, single-column
// pattern if the control or reading is below the fold. Preserve the DOM order,
// original SVG viewport and every handler. Never guess from names or text.
const stackedLayout = `<style data-iframe-stacked-layout media="(min-width: 1000px) and (min-height: 540px)">
  main[data-iframe-columns] {
    display: grid;
    width: min(100%, 1320px);
    box-sizing: border-box;
    grid-template-columns: minmax(0, 4fr) minmax(0, 3fr);
    column-gap: 16px;
    align-items: start;
  }
  main[data-iframe-columns] > * { grid-column: 1 / -1; }
  main[data-iframe-columns] > [data-iframe-visual] { grid-column: 1; grid-row: span 2; }
  main[data-iframe-columns] > [data-iframe-visual] + section,
  main[data-iframe-columns] > [data-iframe-visual] + section + section { grid-column: 2; }
</style>`;

function stackedWorkspace(targets: readonly string[]): string {
  return stackedLayout + `<script data-iframe-stacked-workspace>
(function () {
  function start() {
    var main = document.querySelector('body > main:only-of-type');
    if (!main || main.querySelector('canvas, iframe, [data-maic-workspace]')) return;
    var targets = ${JSON.stringify(targets).replace(/</g, '\\u003c')}.map(function (id) { return document.getElementById(id); }).filter(Boolean);
    var control = targets.find(function (el) { return el.matches('select[data-sync],input[type=range][data-sync]'); });
    var controls = control && control.closest('main > section');
    var model = controls && controls.previousElementSibling;
    var readings = controls && controls.nextElementSibling;
    if (!model || !readings || controls.parentElement !== main || !model.matches('section') || !readings.matches('section')) return;
    var leaf = model.querySelector('svg[viewBox] tspan[data-maic-bind]');
    var svg = leaf && leaf.ownerSVGElement;
    if (!svg || !targets.some(function (el) { return svg.contains(el); })
      || !targets.some(function (el) { return readings.contains(el); })) return;
    var outputs = Array.from(svg.querySelectorAll('tspan[data-maic-bind]'), function (node) {
      return document.getElementById(node.getAttribute('data-maic-bind'));
    });
    if (!outputs.length || !outputs.every(function (el) { return el && readings.contains(el); })) return;
    var panels = [model, controls, readings];
    var labels = svg.querySelectorAll('text, tspan');
    if (labels.length > 80) return;
    function reset() {
      main.removeAttribute('data-iframe-columns');
      model.removeAttribute('data-iframe-visual');
    }
    function fit() {
      reset();
      if (window.innerWidth < 1000 || window.innerHeight < 540 || window.getComputedStyle(main).display !== 'block') return;
      var width = main.clientWidth;
      if (!panels.every(function (p) {
        return p.offsetWidth > width * 0.8 && window.getComputedStyle(p).position === 'static';
      }) || ![control].concat(outputs).some(function (el) { return el.getBoundingClientRect().bottom > window.innerHeight; })) return;
      main.setAttribute('data-iframe-columns', '');
      model.setAttribute('data-iframe-visual', '');
      var visible = [svg, control].concat(outputs).every(function (el) {
        var box = el.getBoundingClientRect();
        return box.width && box.height && box.left >= 0 && box.top >= 0 && box.bottom <= window.innerHeight && box.right <= window.innerWidth;
      });
      var legible = Array.prototype.every.call(labels, function (label) {
        var matrix = label.getScreenCTM();
        return matrix && parseFloat(window.getComputedStyle(label).fontSize) * Math.hypot(matrix.c, matrix.d) >= 12;
      });
      if (!visible || !legible || panels.concat(main).some(function (p) {
        return p.scrollWidth > p.clientWidth + 1 || p.scrollHeight > p.clientHeight + 1;
      })) reset();
    }
    fit();
    window.addEventListener('resize', fit);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
</script>`;
}

export function interactiveWorkspaceMarkup(html: string, options: {
  executionPolicy?: 'learner-paced-v1';
  activityLifecycle?: string;
  initialVisibleTargetIds?: readonly string[];
}): string {
  if (/\bdata-maic-workspace\b/i.test(html)) return layout;
  if (options.executionPolicy === 'learner-paced-v1' && options.activityLifecycle === 'player-managed-v1' && options.initialVisibleTargetIds?.length
    && /<tspan\b[^>]*\bdata-maic-bind\s*=/i.test(html)) return stackedWorkspace(options.initialVisibleTargetIds);
  return '';
}
