/**
 * A formatted change phrase sometimes repeats the quantity already supplied by
 * its prefix. Only touch a plain feedback leaf with a corroborating measurement.
 * Keep authored HTML, formulas, labels, student input and event listeners intact.
 */
export function interactiveFeedbackMarkup(html: string): string {
  if (!/\bdata-maic-feedback\b|\b(?:feedback|comparison|change|delta|result)[-_]?(?:text|message|summary)\b/i.test(html)) return '';
  return String.raw`<script data-iframe-feedback>
(function () {
  function start() {
    var selector = '[data-maic-feedback],p[id],span[id],div[id],li[id]';
    var protectedContext = 'code,pre,kbd,samp,var,math,svg,q,blockquote,cite,textarea,button,label,output,form,[role="textbox"],[contenteditable],[data-sync],[data-maic-bind],.katex,.MathJax,.formula,.math';
    var freeText = 'textarea,input:not([type]),input[type="text" i],input[type="search" i],[contenteditable]:not([contenteditable="false"]),[role="textbox"]';
    function measured(name, text) {
      // A complete quantity before a number, or the exact name of a readout.
      var reading = /(?:^|[。，！？；：\n])\s*([\p{Script=Han}]{2,12}?)\s*(?:为|是|[：:])?\s*[-+]?\d/gu;
      var match;
      while ((match = reading.exec(text))) if (match[1] === name) return true;
      for (var label of document.querySelectorAll('dt')) {
        var value = label.nextElementSibling;
        if (!value || value.tagName !== 'DD' || !/\d/.test(value.textContent) || label.closest(protectedContext)) continue;
        var term = label.textContent.trim().match(/^([\p{Script=Han}]{2,12})(?=[\s(（：:]|$)/u);
        if (term && term[1] === name) return true;
      }
      return false;
    }
    function check(el) {
      if (!el || !el.isConnected || !el.matches('p,span,div,li') || el.childNodes.length !== 1
        || el.firstChild.nodeType !== 3 || !(el.hasAttribute('data-maic-feedback')
          || /^(?:feedback|comparison|change|delta|result)[-_]?(?:text|message|summary)$/i.test(el.id))) return;
      var node = el.firstChild, text = node.data;
      if (text.length > 1600 || /["'“”‘’「」『』《》$=<>\\]/.test(text) || el.closest(protectedContext)) return;
      // Require a full change statement. Never collapse arbitrary repeated
      // syllables, technical terms, quotations or prose by global replacement.
      var prefix = /((?:^|[。，！？；：\n])\s*)([\p{Script=Han}]{2,12})\2(?=\s*(?:(?:增加|减少|升高|降低|上升|下降|增大|减小|提高|缩短|延长)(?:了|到|至)?\s*[-+]?\d|(?:保持不变|没有变化|不变|未变化)(?:[。，！？；\s]|$)))/gu;
      var updated = text.replace(prefix, function (original, boundary, name) {
        if (/^(.+)\1$/u.test(name) || document.querySelector(freeText) || !measured(name, text)) return original;
        return boundary + name;
      });
      if (updated !== text) node.data = updated;
    }
    document.querySelectorAll(selector).forEach(check);
    new window.MutationObserver(function (records) {
      var changed = new Set();
      records.forEach(function (record) {
        changed.add(record.type === 'characterData' ? record.target.parentElement : record.target);
        record.addedNodes.forEach(function (node) {
          if (node.nodeType !== 1) return;
          changed.add(node);
          node.querySelectorAll(selector).forEach(function (el) { changed.add(el); });
        });
      });
      changed.forEach(check);
    }).observe(document.body, { childList: true, characterData: true, subtree: true });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
</script>`;
}
