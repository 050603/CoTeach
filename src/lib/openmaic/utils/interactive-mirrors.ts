/**
 * Only explicit, identical display values are shared. The authored model still
 * owns all calculations, formatting, units, controls and historical comparisons.
 * This same script runs in the isolated generation audit and the lesson player.
 */
export function interactiveMirrorMarkup(html: string): string {
  if (!/\bdata-maic-bind\s*=/i.test(html)) return '';
  return String.raw`<script data-iframe-value-mirrors>
(function () {
  function start() {
    var selector = 'span[data-maic-bind], tspan[data-maic-bind]';
    var bindings = [];
    // When the identical source is attached to both sides of a comparison,
    // protect the authored baseline. Never guess the value or freeze a
    // different quantity, a live history renderer or an ordinary table.
    function isBaseline(target, source) {
      var cell = target.closest('td');
      if (!cell || cell.colSpan !== 1 || cell.rowSpan !== 1) return false;
      var row = cell.parentElement, body = row && row.parentElement;
      if (!body || body.tagName !== 'TBODY' || body.rows.length !== 2) return false;
      var other = body.rows[0] === row ? body.rows[1] : body.rows[0];
      function heading(r) {
        var header = r.cells[0];
        return header && header.matches('th[scope="row"]') ? header.textContent.trim() : '';
      }
      if (!/^(初始|起始|基准)(状态|值|读数)?$|^(initial|starting|baseline)( state| value| reading)?$/i.test(heading(row))
        || !/^当前(状态|值|读数)?$|^(current|now)( state| value| reading)?$/i.test(heading(other))) return false;
      var live = other.cells[cell.cellIndex];
      return live && live.colSpan === 1 && live.rowSpan === 1 && row.cells.length === other.cells.length
        && target.textContent.trim() !== '' && Array.from(live.querySelectorAll(selector)).some(function (mirror) {
          return mirror.getAttribute('data-maic-bind') === source.id;
        });
    }
    function discover() {
      bindings = [];
      var sources = new Map();
      document.querySelectorAll('[id]').forEach(function (node) {
        sources.set(node.id, sources.has(node.id) ? null : node);
      });
      document.querySelectorAll(selector).forEach(function (target) {
        var source = sources.get(target.getAttribute('data-maic-bind'));
        if (!source || !source.matches('output,span,tspan,text,strong,b,em,dd,td')
          || source.hasAttribute('data-maic-bind') || source.contains(target) || target.contains(source)) return;
        if (isBaseline(target, source)) {
          // In this iframe the baseline is static. Remove only this
          // conflicting live declaration so the audit sees the same model.
          target.removeAttribute('data-maic-bind');
          return;
        }
        bindings.push([source, target]);
      });
    }
    function sync() {
      bindings.forEach(function (pair) {
        var source = pair[0], target = pair[1];
        if (source.childElementCount || target.childElementCount) return;
        if (target.textContent !== source.textContent) target.textContent = source.textContent;
      });
    }
    // Re-discover only when a redraw replaces a binding, not on each text edit.
    function containsBinding(node) {
      return node.nodeType === 1 && (node.matches('[id],[data-maic-bind]') || node.querySelector('[id],[data-maic-bind]'));
    }
    var observer = new window.MutationObserver(function (records) {
      if (records.some(function (record) {
        return record.type === 'attributes'
          || Array.prototype.some.call(record.addedNodes, containsBinding)
          || Array.prototype.some.call(record.removedNodes, containsBinding);
      })) discover();
      sync();
    });
    discover();
    sync();
    observer.observe(document.body, { subtree: true, childList: true, characterData: true,
      attributes: true, attributeFilter: ['id', 'data-maic-bind'] });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
</script>`;
}
