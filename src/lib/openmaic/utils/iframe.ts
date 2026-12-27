import { browserAppUrl } from "@/lib/browser/campus-path";
import { INTERACTIVE_RUNTIME_VERSIONS } from '@/lib/browser/runtime-asset-versions';
import { insertInteractiveHeadMarkup } from '@openmaic/generation/interactive-html';
import { interactiveFitShim } from '../interactive/content-fit-shim';
import { interactiveStateBridge, legacyMountBridge } from './interactive-state';

/**
 * In-memory localStorage/sessionStorage shim, injected as the FIRST thing in the
 * document so the page's own scripts see working storage.
 *
 * The interactive iframe is sandboxed `allow-scripts` WITHOUT `allow-same-origin`
 * (intentional — combining them negates the sandbox for LLM-authored HTML). In a
 * null-origin document, touching `window.localStorage` throws a SecurityError;
 * many generated pages read/write storage in their setup code, so that throw
 * crashes the script before anything renders → a blank/black widget. This shim
 * replaces both storages with an in-memory implementation when the real ones are
 * inaccessible, keeping the sandbox intact while letting storage-using pages run.
 */
const STORAGE_SHIM = `<script data-iframe-storage-shim>
(function () {
  function makeStore() {
    var data = Object.create(null);
    return {
      getItem: function (k) { k = String(k); return Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null; },
      setItem: function (k, v) { data[String(k)] = String(v); },
      removeItem: function (k) { delete data[String(k)]; },
      clear: function () { data = Object.create(null); },
      key: function (i) { var keys = Object.keys(data); return i < keys.length ? keys[i] : null; },
      get length() { return Object.keys(data).length; }
    };
  }
  ['localStorage', 'sessionStorage'].forEach(function (name) {
    var ok = false;
    try { var s = window[name]; if (s) { s.getItem('__probe__'); ok = true; } } catch (e) { ok = false; }
    if (!ok) {
      try { Object.defineProperty(window, name, { value: makeStore(), configurable: true }); } catch (e) {}
    }
  });
})();
</script>`;

const INTERACTIVE_RUNTIME_BASE = '/api/openmaic/interactive-runtime';
const PYODIDE_RUNTIME_BASE = `${INTERACTIVE_RUNTIME_BASE}/pyodide/${INTERACTIVE_RUNTIME_VERSIONS.pyodide}/`;
const PYODIDE_LOADER_URL = `${PYODIDE_RUNTIME_BASE}pyodide.js`;
const THREE_RUNTIME_BASE = `${INTERACTIVE_RUNTIME_BASE}/three/0.160.0/`;

/**
 * Generated classrooms historically referenced public CDNs directly. The app's
 * CSP deliberately blocks arbitrary third-party scripts, so those pages could
 * stop before their own error UI ran and leave the learner on an eternal
 * "loading Python" message. Keep persisted classroom HTML immutable and route
 * the known executable runtimes through our same-origin, allowlisted service at
 * render time instead.
 */
function rewriteInteractiveRuntimeUrls(html: string): string {
  const rewritten = html
    .replace(
      /(?:https?:)?\/\/(?:unpkg\.com\/three|cdn\.jsdelivr\.net\/npm\/three)(?:@[^/"'\s<>]+)?\/(build\/|examples\/jsm\/|addons\/)/gi,
      (_match, assetPath: string) => `${THREE_RUNTIME_BASE}${assetPath.toLowerCase() === 'addons/' ? 'examples/jsm/' : assetPath}`,
    )
    .replace(
      /https?:\/\/cdn\.jsdelivr\.net\/pyodide\/v[^/"'\s<>]+\/full\//gi,
      PYODIDE_RUNTIME_BASE,
    )
    .replace(
      /https?:\/\/cdn\.jsdelivr\.net\/npm\/pyodide@[^/"'\s<>]+\//gi,
      PYODIDE_RUNTIME_BASE,
    )
    .replace(
      /https?:\/\/unpkg\.com\/pyodide@[^/"'\s<>]+\//gi,
      PYODIDE_RUNTIME_BASE,
    )
    .replace(
      /https?:\/\/pyodide-cdn2\.iodide\.io\/v[^/"'\s<>]+\/full\//gi,
      PYODIDE_RUNTIME_BASE,
    )
    .replace(
      /https?:\/\/cdn\.jsdelivr\.net\/npm\/codemirror@5\.[^/"'\s<>]+\//gi,
      `${INTERACTIVE_RUNTIME_BASE}/codemirror/`,
    )
    .replace(
      /https?:\/\/cdnjs\.cloudflare\.com\/ajax\/libs\/codemirror\/5\.[^/"'\s<>]+\/codemirror\.min\.css/gi,
      `${INTERACTIVE_RUNTIME_BASE}/codemirror/lib/codemirror.css`,
    )
    .replace(
      /https?:\/\/cdnjs\.cloudflare\.com\/ajax\/libs\/codemirror\/5\.[^/"'\s<>]+\/codemirror\.min\.js/gi,
      `${INTERACTIVE_RUNTIME_BASE}/codemirror/lib/codemirror.js`,
    )
    .replace(
      /https?:\/\/cdnjs\.cloudflare\.com\/ajax\/libs\/codemirror\/5\.[^/"'\s<>]+\//gi,
      `${INTERACTIVE_RUNTIME_BASE}/codemirror/`,
    )
    .replace(
      /(\/api\/openmaic\/interactive-runtime\/codemirror\/[^"'\s<>]+)\.min\.(js|css)/gi,
      '$1.$2',
    )
    .replace(
      /https?:\/\/cdn\.jsdelivr\.net\/npm\/katex@[^/"'\s<>]+\/dist\//gi,
      `${INTERACTIVE_RUNTIME_BASE}/katex/`,
    )
    // Persisted generated HTML remains untouched. Version its known local
    // executable dependencies when rendering, including relative imports and
    // loader indexURL bases, so all browser cache keys include package identity.
    .replace(/(\/api\/openmaic\/interactive-runtime\/)(codemirror|katex|pyodide)\/(?!\d+\.\d+\.\d+\/)/gi,
      (_match, prefix: string, name: string) => `${prefix}${name.toLowerCase()}/${INTERACTIVE_RUNTIME_VERSIONS[name.toLowerCase()]}/`);

  // Pyodide 0.25 constructs `new URL(indexURL)` without a base, so a root-
  // relative string is invalid inside srcDoc (`window.location` is
  // `about:srcdoc`). Resolve it against the inherited document base first.
  return rewritten.replace(
    /(\bindexURL\s*:\s*)(["'])\/api\/openmaic\/interactive-runtime\/pyodide\/(?:\d+\.\d+\.\d+\/)?\2/gi,
    (_match, prefix: string) =>
      `${prefix}new URL('${PYODIDE_RUNTIME_BASE}', document.baseURI).href`,
  );
}

function usesPyodide(html: string): boolean {
  return /\bloadPyodide\s*\(/.test(html);
}

/**
 * Compatibility loader for persisted AI-generated Python pages.
 *
 * Some historical pages call `loadPyodide()` without including the loader,
 * put the loader after the call, or mark it async/defer. Define the API before
 * any generated script runs and lazily fetch the allowlisted same-origin copy.
 * A normal blocking Pyodide script may overwrite this function; otherwise the
 * first call loads it. Failed loader requests are cleared so the page's Retry
 * button can make a fresh attempt instead of reusing a permanently rejected
 * promise.
 */
const PYODIDE_LOADER_SHIM = `<script data-iframe-pyodide-loader>
(function () {
  var runtimeBase = new URL('${PYODIDE_RUNTIME_BASE}', document.baseURI).href;
  var loaderUrl = '${PYODIDE_LOADER_URL}';
  if (typeof window.loadPyodide === 'function') return;

  var loaderPromise = null;
  function getLoader() {
    if (loaderPromise) return loaderPromise;
    loaderPromise = new Promise(function (resolve, reject) {
      var script = document.createElement('script');
      var timeout = window.setTimeout(function () {
        loaderPromise = null;
        script.remove();
        reject(new Error('Python runtime loader timed out'));
      }, 15000);
      script.src = loaderUrl;
      script.async = true;
      script.onload = function () {
        window.clearTimeout(timeout);
        var loader = window.loadPyodide;
        if (typeof loader !== 'function' || loader === lazyLoadPyodide) {
          loaderPromise = null;
          reject(new Error('Python runtime loader did not expose loadPyodide'));
          return;
        }
        resolve(loader);
      };
      script.onerror = function () {
        window.clearTimeout(timeout);
        loaderPromise = null;
        script.remove();
        reject(new Error('Failed to load the local Python runtime'));
      };
      (document.head || document.documentElement).appendChild(script);
    });
    return loaderPromise;
  }

  function lazyLoadPyodide(options) {
    return getLoader().then(function (loader) {
      var safeOptions = {};
      if (options && typeof options === 'object') {
        Object.keys(options).forEach(function (key) { safeOptions[key] = options[key]; });
      }
      safeOptions.indexURL = runtimeBase;
      return loader(safeOptions);
    });
  }

  Object.defineProperty(window, 'loadPyodide', {
    configurable: true,
    writable: true,
    value: lazyLoadPyodide
  });
})();
</script>`;

/**
 * Runtime-error capture, injected as the VERY FIRST script so it observes errors
 * from the storage shim and every page script that follows. Generated interactive
 * pages frequently die on a runtime error (a `JSON.parse` of malformed config, a
 * reference to a CDN lib that failed to load, …) → the script aborts and the
 * widget renders blank. The sandboxed (null-origin) iframe can't be read by the
 * editor, but it CAN `postMessage` out: this forwards `window.onerror`, unhandled
 * rejections and `console.error` to the parent, which stores them per scene and
 * feeds them to the editor agent — so it can diagnose a blank page instead of
 * guessing. Only touches `window.*` so it stays sandbox-safe and unit-testable.
 *
 * The most important errors (a `JSON.parse` that aborts setup) fire SYNCHRONOUSLY
 * while srcDoc parses — potentially before the parent has subscribed its `message`
 * listener (which it installs from a passive effect after inserting the iframe).
 * To avoid losing exactly the errors this feature exists to surface, every post is
 * also buffered, and the shim re-emits the whole buffer when the parent sends a
 * `{ __maicErrorReplayRequest: true }` message once its listener is ready. The
 * parent dedups, so the live + replayed copies collapse to one.
 */
// Browser layout notifications do not signal a failed script or an exception.
const RESIZE_OBSERVER_NOTICE = '/^ResizeObserver loop (?:completed with undelivered notifications|limit exceeded)[.]?$/u';

const errorCaptureShim = (documentRevision?: string) => `<script data-iframe-error-shim>
(function () {
  var buffer = [];
  function emit(errorKind, message) {
    try {
      window.parent.postMessage(
        { __maicInteractive: true, documentRevision: ${JSON.stringify(documentRevision ?? null).replace(/</g, '\\u003c')}, kind: 'runtime-error', errorKind: errorKind, message: message },
        '*'
      );
    } catch (e) {}
  }
  function post(errorKind, message) {
    message = String(message).slice(0, 1200);
    if (buffer.length < 50) buffer.push([errorKind, message]);
    emit(errorKind, message);
  }
  window.addEventListener('message', function (e) {
    var d = e && e.data;
    if (d && d.__maicErrorReplayRequest === true) {
      for (var i = 0; i < buffer.length; i++) emit(buffer[i][0], buffer[i][1]);
    }
  });
  window.addEventListener('error', function (e) {
    if (!e.error && ${RESIZE_OBSERVER_NOTICE}.test(e.message || '')) return;
    if (e && e.message) {
      post('error', e.message + (e.filename ? ' (' + e.filename + ':' + (e.lineno || 0) + ')' : ''));
    } else if (e && e.target && (e.target.src || e.target.href)) {
      post('resource', 'Failed to load resource: ' + (e.target.src || e.target.href));
    }
  }, true);
  window.addEventListener('unhandledrejection', function (e) {
    var r = e && e.reason;
    post('unhandledrejection', (r && (r.stack || r.message)) || r || 'unhandled promise rejection');
  });
  window.addEventListener('maic-activity-error', function (e) {
    post('initial-view', e.detail || 'Activity initial view is not ready');
  });
  try {
    var c = window.console;
    if (c && c.error) {
      var _ce = c.error;
      c.error = function () {
        try { post('console.error', Array.prototype.map.call(arguments, function (a) { return (a && a.stack) || String(a); }).join(' ')); } catch (e) {}
        return _ce.apply(c, arguments);
      };
    }
  } catch (e) {}
})();
</script>`;

const learnerActionShim = (documentRevision?: string) => `
  function retainLearnerAction(e) {
    // Replay/apply-state and scripted setup must never count as learner actions.
    if (!e.isTrusted) return;
    var t = e.target && e.target.closest && e.target.closest('button,input,select,textarea,[role=button],[data-sync]');
    if (!t || t.type === 'password' || t.type === 'hidden' || /password|token|secret|credential|api.?key/i.test((t.id || '') + ' ' + (t.name || '') + ' ' + (t.autocomplete || ''))) return;
    var action = { event: e.type, control: String(t.id || t.name || t.getAttribute('data-sync') || t.tagName).slice(0,160), inputType: String(t.type || '').slice(0,32) };
    if (t.type === 'checkbox' || t.type === 'radio') action.checked = !!t.checked;
    if (typeof t.value === 'string') action.textLength = t.value.length;
    try { window.parent.postMessage({ __maicInteractive: true, documentRevision: ${JSON.stringify(documentRevision ?? null).replace(/</g, '\\u003c')}, kind: 'learner-action', action: action }, '*'); } catch (error) {}
  }
  document.addEventListener('click', retainLearnerAction, true);
  document.addEventListener('change', retainLearnerAction, true);
`;

/**
 * OpenMAIC c8f2e91a widgets own their rendering, library setup and step
 * navigation. Observe the upstream readiness promise and mirror the existing
 * classroom controls without interpreting lesson JS or taking over its UI.
 */
const nativeWidgetShim = (revision?: string) => `<script data-iframe-interaction-sync>
(function () {
  var learnerPaced = true;
  var revision = ${JSON.stringify(revision ?? null).replace(/</g, '\\u003c')};
  var ready = false, loaded = false, failed = false, draws = 0, queuedState;
  function send(kind, state) {
    window.parent.postMessage({ __maicInteractive: true, documentRevision: revision, kind: kind, state: state }, '*');
  }
  function postState(state) { if (ready) send('state-broadcast', state); }
  ${interactiveStateBridge}
  ${learnerActionShim(revision)}
  function checkReady() {
    if (!loaded || draws || failed || ready || window.innerWidth <= 1 || window.innerHeight <= 1) return;
    ready = true;
    // Any input events before the first draw may have scheduled a capture.
    lastSent = '';
    if (queuedState) applyState(queuedState);
    queuedState = null;
    send('activity-ready');
    if (!lastApplied) scheduleBroadcast();
  }
  function afterDraw() {
    window.requestAnimationFrame(function () { window.requestAnimationFrame(checkReady); });
  }
  window.__openmaicWaitForStaticRuntime = function (value) {
    if (ready) return value;
    draws++;
    return Promise.resolve(value).then(function (result) {
      draws--;
      afterDraw();
      return result;
    }, function (error) {
      failed = true;
      window.dispatchEvent(new window.CustomEvent('maic-activity-error', { detail: String(error) }));
      throw error;
    });
  };
  window.addEventListener('error', function (event) {
    if (!event.error && ${RESIZE_OBSERVER_NOTICE}.test(event.message || '')) return;
    if (event.message || event.target?.tagName === 'SCRIPT') failed = true;
  }, true);
  window.addEventListener('unhandledrejection', function () { failed = true; });
  window.addEventListener('load', function () { loaded = true; afterDraw(); }, { once: true });
  window.addEventListener('resize', afterDraw);
  ['input', 'change', 'pointerup', 'keyup', 'click', 'reset'].forEach(function (event) {
    document.addEventListener(event, scheduleBroadcast, true);
  });
  window.addEventListener('message', function (e) {
    if (e.source !== window.parent || !e.data) return;
    var d = e.data;
    if (d.__maicActivityStatusRequest === true && ready) send('activity-ready');
    if (d.__maicInteractive !== true || d.kind !== 'apply-state') return;
    if (ready) applyState(d.state);
    else queuedState = d.state;
  });
})();
</script>`;

/**
 * Interaction sync bridge — lets the parent (teacher's InteractiveIframeHost)
 * capture user manipulations inside the iframe and replay them on another
 * iframe (student's projected-readonly copy).
 *
 * A document may register its own snapshot. Otherwise the bridge uses
 * annotated controls or non-text classroom controls on learner-paced pages.
 * Applications from the parent never count as learner actions.
 *
 * The script is sandbox-safe: only touches `window.*` and `document.*`, never
 * the parent DOM.
 */
const interactionSyncShim = (explicitComplete: boolean, explicitReset: boolean, initialVisibleTargetIds: readonly string[], documentRevision?: string, learnerPaced = false, playerManaged = false, needsMount = false) => `<script data-iframe-interaction-sync>
(function () {
  var declarativeComplete = ${!explicitComplete};
  var declarativeReset = ${!explicitReset};
  var ready = false;
  var learnerPaced = ${learnerPaced};
  var playerManaged = ${playerManaged};
  var loaded = false;
  var runtimeFailures = 0;
  var initialTargets = ${JSON.stringify(initialVisibleTargetIds).replace(/</g, '\\u003c')};
  function viewportOverlay(el) {
    for (var item = el; item; item = item.parentElement) {
      var position = window.getComputedStyle(item).position;
      if (position === 'fixed' || position === 'sticky') return item;
    }
    return null;
  }
  function targetHit(el, x, y) {
    if (!(x >= 0 && x < window.innerWidth && y >= 0 && y < window.innerHeight)) return false;
    var stack = document.elementsFromPoint(x, y);
    if (!stack.length || !el.contains(stack[0])) return false;
    if (!el.ownerSVGElement) return true;
    // A transparent hit area can be the top child of an otherwise painted
    // group. Only look through the group's own layers. A sibling overlay
    // still blocks the target, even when something underneath is visible.
    for (var i = 0; i < stack.length && i < 16 && el.contains(stack[i]); i++) {
      if (hasSvgPaint(el, stack[i])) return true;
    }
    return false;
  }
  function hasSvgPaint(el, hit) {
    // SVG hit testing can include fully transparent paint and invisible groups.
    for (var child = hit; child !== el; child = child.parentElement) {
      var style = window.getComputedStyle(child);
      if (style.opacity === '0' || style.visibility !== 'visible') return false;
    }
    if (hit.localName === 'g') return false;
    if (!hit.getPointAtLength && hit.localName !== 'text' && hit.localName !== 'tspan') return true;
    var css = window.getComputedStyle(hit);
    var clear = /^(none|transparent|rgba\\(.+,\\s*0\\))$/;
    return (hit.localName !== 'line' && !clear.test(css.fill) && css.fillOpacity !== '0')
      || (!clear.test(css.stroke) && css.strokeOpacity !== '0' && parseFloat(css.strokeWidth) > 0);
  }
  function visibleSvgMark(el) {
    // A sparse diagram can miss every grid point. Probe actual projected marks
    // with a bounded walk, still requiring the top hit to belong to the target.
    var walker = document.createTreeWalker(el, window.NodeFilter.SHOW_ELEMENT);
    var shape = el, samples = [0.5, 0.25, 0.75];
    for (var i = 0; shape && i < 32; i++, shape = walker.nextNode()) {
      if (!shape.matches('path,rect,circle,ellipse,line,polyline,polygon,text,use,image')) continue;
      var box = shape.getBoundingClientRect();
      if (!box.width && !box.height) continue;
      if (visibleMarkAtSample(el, shape, box, samples)) return true;
      // An illustration can be deliberately transparent to pointer input so
      // dragging the underlying scene still works. Probe its painted pixels
      // synchronously, without exposing a disabled control or retaining edits.
      if (window.getComputedStyle(shape).pointerEvents !== 'none' || !shape.style
        || shape.closest('a,button,[onclick],[draggable=true],[role=button],[role=link],[role=slider],[role=checkbox],[role=radio],[role=switch]')) continue;
      var original = shape.getAttribute('style');
      try {
        shape.style.setProperty('pointer-events', 'visiblePainted', 'important');
        if (visibleMarkAtSample(el, shape, box, samples)) return true;
      } finally {
        if (original === null) shape.removeAttribute('style');
        else shape.setAttribute('style', original);
      }
    }
    return false;
  }
  function visibleMarkAtSample(el, shape, box, samples) {
    if (targetHit(el, box.left + box.width / 2, box.top + box.height / 2)) return true;
    if (!shape.getPointAtLength) return false;
    try {
      var matrix = shape.getScreenCTM(), length = shape.getTotalLength();
      if (!matrix || !length) return false;
      for (var j = 0; j < samples.length; j++) {
        var point = shape.getPointAtLength(length * samples[j]).matrixTransform(matrix);
        if (targetHit(el, point.x, point.y)) return true;
      }
    } catch { /* An unrenderable path must not hide another valid mark. */ }
    return false;
  }
  function availableInitialTarget(el, rect) {
    if (!document.elementsFromPoint) return true;
    var x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
    // Below-fold content remains in its original position. Readiness must not
    // scroll through the page or demand that every control fits one screen.
    if (x < 0 || x >= window.innerWidth || y < 0 || y >= window.innerHeight) return true;
    var xs = [0.25, 0.5, 0.75], ys = [0.25, 0.5, 0.75];
    for (var ix = 0; ix < xs.length; ix++) for (var iy = 0; iy < ys.length; iy++) {
      var px = rect.left + rect.width * xs[ix], py = rect.top + rect.height * ys[iy];
      if (targetHit(el, px, py)) return true;
    }
    if (el.ownerSVGElement && visibleSvgMark(el)) return true;
    var blocker = viewportOverlay(document.elementsFromPoint(x, y)[0]);
    if (!blocker || viewportOverlay(el)) return false;
    // A sticky task toolbar can temporarily cover a normal-flow control.
    // Prove a reachable, unobstructed position in its actual scroll container
    // without moving it. A full-screen mask or a locked/clipped page fails.
    for (var parent = el.parentElement; parent; parent = parent.parentElement) {
      var css = window.getComputedStyle(parent), bounds = parent.getBoundingClientRect();
      if ((css.overflowY === 'hidden' || css.overflowY === 'clip')
        && (parent === document.body || parent === document.documentElement || rect.top < bounds.top || rect.bottom > bounds.bottom)) return false;
      var maxScroll = parent.scrollHeight - parent.clientHeight;
      if (maxScroll <= 0 || !((css.overflowY === 'auto' || css.overflowY === 'scroll') || parent === document.scrollingElement)) continue;
      var top = Math.max(0, bounds.top), bottom = Math.min(window.innerHeight, bounds.bottom);
      var cover = blocker.getBoundingClientRect();
      var slots = [[top, Math.min(bottom, cover.top)], [Math.max(top, cover.bottom), bottom]];
      var minimumTop = rect.top - (maxScroll - parent.scrollTop), maximumTop = rect.top + parent.scrollTop;
      for (var s = 0; s < slots.length; s++) {
        var first = Math.max(minimumTop, slots[s][0] + 2), last = Math.min(maximumTop, slots[s][1] - rect.height - 2);
        if (first > last) continue;
        var candidate = Math.max(first, Math.min(last, rect.top)), clear = true;
        for (var probe = 0; probe < ys.length; probe++) {
          var covering = viewportOverlay(document.elementsFromPoint(x, candidate + rect.height * ys[probe])[0]);
          if (covering && !covering.contains(el)) { clear = false; break; }
        }
        if (clear) return true;
      }
      return false;
    }
    return false;
  }
  function postActivity(kind, payload) {
    if (applying && kind !== 'activity-ready') return;
    var message = { __maicInteractive: true, documentRevision: ${JSON.stringify(documentRevision ?? null).replace(/</g, '\\u003c')}, kind: kind };
    if (payload && payload.responses && typeof payload.responses === 'object' && !Array.isArray(payload.responses)) message.responses = payload.responses;
    try { window.parent.postMessage(message, '*'); } catch (e) {}
  }
  function visibleToggleLabel(input) {
    if (input.tagName !== 'INPUT' || !/^(checkbox|radio)$/.test(input.type) || input.disabled) return false;
    // A styled switch keeps its native hit area transparent inside a visible
    // label. Both the native input and its labelled surface must be reachable.
    var rect = input.getBoundingClientRect();
    return Array.prototype.some.call(input.labels || [], function (label) {
      if (!label.contains(input) || !label.textContent.trim()) return false;
      var box = label.getBoundingClientRect();
      return box.width > 0 && box.height > 0
        && Math.min(box.right, rect.right) > Math.max(box.left, rect.left)
        && Math.min(box.bottom, rect.bottom) > Math.max(box.top, rect.top)
        && availableInitialTarget(label, box);
    });
  }
  function reportActivityReady() {
      for (var i = 0; i < initialTargets.length; i++) {
        var el = document.getElementById(initialTargets[i]);
        var visible = !!el;
        for (var ancestor = el; ancestor && visible; ancestor = ancestor.parentElement) {
          var css = window.getComputedStyle(ancestor);
          if (ancestor.hidden || css.display === 'none' || css.visibility === 'hidden' || css.visibility === 'collapse' || css.contentVisibility === 'hidden'
            || (css.opacity === '0' && !(ancestor === el && visibleToggleLabel(el)))) visible = false;
        }
        var rect = el && el.getBoundingClientRect();
        // Horizontal and vertical SVG strokes can have a zero-area geometry box.
        if (!rect || (!rect.width && !rect.height) || (!el.ownerSVGElement && (!rect.width || !rect.height))) visible = false;
        if (visible && !availableInitialTarget(el, rect)) visible = false;
        if (!visible) {
          window.dispatchEvent(new window.CustomEvent('maic-activity-error', { detail: 'Teaching target is missing, hidden or covered: ' + initialTargets[i] }));
          return;
        }
      }
      ready = true;
      postActivity('activity-ready');
  }
  var targetObserver, targetDeadline, mountSettled = false;
  function endTargetWait() {
    if (targetObserver) targetObserver.disconnect();
    window.clearTimeout(targetDeadline);
    targetObserver = null;
    mountSettled = true;
  }
  function checkPlayerReady() {
    if (!loaded || ready || runtimeFailures || window.innerWidth <= 1 || window.innerHeight <= 1) return;
    // A deferred render may finish after load. Listen only while required
    // nodes are absent, then run the same visibility and hit checks once.
    if (!mountSettled && initialTargets.some(function (id) { return !document.getElementById(id); })) {
      if (!targetObserver) {
        targetObserver = new window.MutationObserver(checkPlayerReady);
        targetObserver.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['id'] });
        targetDeadline = window.setTimeout(function () { endTargetWait(); checkPlayerReady(); }, 500);
      }
      return;
    }
    endTargetWait();
    reportActivityReady();
  }
  if (playerManaged) {
    // Previously authored standalone fallbacks may read or reassign the API.
    // The player retains event ownership and tolerates those no-op fallbacks.
    var ignoreActivityCall = function () {};
    var activityCompatibility = Object.freeze({ ready: ignoreActivityCall, complete: ignoreActivityCall, reset: ignoreActivityCall });
    Object.defineProperty(window, '__maicActivity', {
      get: function () { return activityCompatibility; }, set: ignoreActivityCall
    });
    window.addEventListener('error', function (event) {
      if (!event.error && ${RESIZE_OBSERVER_NOTICE}.test(event.message || '')) return;
      if (event.message || (event.target && event.target.tagName === 'SCRIPT')) runtimeFailures++;
    }, true);
    window.addEventListener('unhandledrejection', function () { runtimeFailures++; });
    function afterLoad() {
      loaded = true;
      window.requestAnimationFrame(function () { window.requestAnimationFrame(checkPlayerReady); });
    }
    if (document.readyState === 'complete') afterLoad();
    else window.addEventListener('load', afterLoad, { once: true });
    window.addEventListener('resize', checkPlayerReady);
  } else {
    // Legacy activities own their meaning and may submit learner evidence.
    window.__maicActivity = {
      ready: reportActivityReady,
      complete: function (payload) { postActivity('activity-complete', payload); },
      reset: function () { postActivity('activity-reset'); }
    };
  }
  function postState(state) {
    window.parent.postMessage({ __maicInteractive: true, documentRevision: ${JSON.stringify(documentRevision ?? null).replace(/</g, '\\u003c')}, kind: 'state-broadcast', state: state }, '*');
  }
  ${interactiveStateBridge}
  ${needsMount ? legacyMountBridge : ''}
  ${learnerActionShim(documentRevision)}
  document.addEventListener('input', scheduleBroadcast, true);
  document.addEventListener('change', scheduleBroadcast, true);
  if (learnerPaced) {
    document.addEventListener('pointerup', scheduleBroadcast, true);
    document.addEventListener('keyup', scheduleBroadcast, true);
    document.addEventListener('reset', scheduleBroadcast, true);
  }
  document.addEventListener('click', function (e) {
    var t = e.target;
    if (learnerPaced || (t && t.closest && t.closest('[data-sync],[data-sync-region]'))) scheduleBroadcast();
    if (!t || !t.closest) return;
    if (learnerPaced && !adapter && t.closest('button[data-activity-reset]')) noteReset(e);
    if (adapter && t.closest('button[data-activity-reset]')) {
      resetEvent = e;
      window.setTimeout(function () { if (resetEvent === e) resetEvent = null; }, 0);
    }
    if (playerManaged) {
      var control = t.closest('button[data-activity-reset],button[data-activity-complete]');
      if (!e.isTrusted || !ready || !control || control.disabled || control.type !== 'button') return;
      var kind = control.hasAttribute('data-activity-reset') ? 'activity-reset' : 'activity-complete';
      var failuresBeforeClick = runtimeFailures;
      // Run after the authored click handlers and their state updates.
      setTimeout(function () {
        if (e.defaultPrevented || runtimeFailures !== failuresBeforeClick) return;
        scheduleBroadcast();
        postActivity(kind);
      }, 0);
      return;
    }
    if (t.closest('[data-activity-reset],button[type="reset"],input[type="reset"],#reset-btn')) {
      if (declarativeReset) setTimeout(function () { if (!e.defaultPrevented) window.__maicActivity.reset(); }, 0);
      return;
    }
    if (declarativeComplete && t.closest('[data-activity-complete],[data-complete],#finish-btn')) {
      setTimeout(function () { if (!e.defaultPrevented) window.__maicActivity.complete(); }, 0);
    }
  }, true);
  // Initial broadcast once the DOM is ready so late-loading viewers get current state
  function initialBroadcast() {
    if (!lastApplied && !lastSent) scheduleBroadcast();
  }
  if (document.readyState === 'complete') initialBroadcast();
  else window.addEventListener('load', function () { setTimeout(initialBroadcast, 100); });

  // Apply side: receive state from parent and restore element values
  window.addEventListener('message', function (e) {
    var d = e && e.data;
    // Narration targets may legitimately start below the fold on a small
    // screen. Bring the adopted target into view before its authored highlight
    // handler runs, without changing the page's layout or legacy behavior.
    if (learnerPaced && e.source === window.parent && d && d.type === 'HIGHLIGHT_ELEMENT' && typeof d.target === 'string') {
      var target;
      try { target = document.querySelector(d.target); } catch (ignored) {}
      if (target && initialTargets.indexOf(target.id) !== -1) {
        var box = target.getBoundingClientRect();
        // Browser scroll offsets round to device pixels while DOMRects retain
        // fractions. One CSS pixel avoids repeating an already settled scroll.
        var outsideY = box.height <= window.innerHeight ? box.top < -1 || box.bottom > window.innerHeight + 1 : box.bottom <= 0 || box.top >= window.innerHeight;
        var outsideX = box.width <= window.innerWidth ? box.left < -1 || box.right > window.innerWidth + 1 : box.right <= 0 || box.left >= window.innerWidth;
        if ((outsideY || outsideX) && target.scrollIntoView) target.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
      }
    }
    if (d && d.__maicActivityStatusRequest === true) {
      if (playerManaged && !ready && e.source === window.parent) { checkPlayerReady(); return; }
      if (ready) postActivity('activity-ready');
      return;
    }
    if (e.source !== window.parent || !d || d.__maicInteractive !== true || d.kind !== 'apply-state') return;
    applyState(d.state);
  });
})();
</script>`;

/** An authored lifecycle API owns validation and evidence requirements. Its
 * declarative button is only a compatibility hint: clicking it must not bypass
 * a handler that rejects an incomplete attempt. Computed methods cover the
 * generated forwarding helpers that dispatch activity('complete'/'reset'). */
function usesExplicitActivityMethod(html: string, method: 'complete' | 'reset'): boolean {
  return new RegExp(`\\b__maicActivity(?:['\"]\\s*\\])?\\s*(?:(?:\\?\\.|\\.)\\s*${method}\\b|(?:\\?\\.)?\\s*\\[\\s*(?:['\"]${method}['\"]|[A-Za-z_$][\\w$]*)\\s*\\])`).test(html);
}

/**
 * Patch embedded HTML to display correctly inside an iframe.
 *
 * Injects a runtime-error capture shim + a storage shim (so sandboxed pages that
 * use localStorage don't crash) plus CSS that ensures proper sizing and scrolling
 * behavior when HTML content is rendered via srcDoc in an iframe. The shims are
 * placed first so they run before the page's own scripts (error capture first, so
 * it also observes the storage shim). An interaction sync shim is also injected
 * so teacher manipulations inside projected interactive scenes can be replayed
 * on student devices.
 */
export function patchHtmlForIframe(html: string, options: {
  initialVisibleTargetIds?: readonly string[];
  documentRevision?: string;
  executionPolicy?: 'learner-paced-v1';
  activityLifecycle?: import('../types/stage').InteractiveActivityLifecycle;
} = {}): string {
  const runtimePatchedHtml = rewriteInteractiveRuntimeUrls(html);
  const iframeCss = `<style data-iframe-patch>
  html, body {
    width: 100%;
    height: 100%;
    margin: 0;
    padding: 0;
    overflow-x: hidden;
    overflow-y: auto;
  }
  /* Fix min-h-screen: in iframes 100vh is the iframe height, which is correct,
     but ensure body actually fills it */
  body { min-height: 100vh; }
</style>`;

  const pyodideLoader = usesPyodide(runtimePatchedHtml) ? `\n${PYODIDE_LOADER_SHIM}` : '';
  // Some archived drafts use the earlier mount API. Already-published
  // documents carry their own implementation and must retain it verbatim.
  const needsMount = options.executionPolicy === 'learner-paced-v1'
    && /\bmaic\s*\.\s*mount\s*\(/.test(html) && !html.includes('data-maic-free-design');
  const native = options.activityLifecycle === 'openmaic-native-v1' && options.executionPolicy === 'learner-paced-v1';
  const syncShim = native ? nativeWidgetShim(options.documentRevision) : interactionSyncShim(
    options.executionPolicy === 'learner-paced-v1' || usesExplicitActivityMethod(html, 'complete'),
    options.executionPolicy === 'learner-paced-v1' || usesExplicitActivityMethod(html, 'reset'),
    options.initialVisibleTargetIds ?? [],
    options.documentRevision,
    options.executionPolicy === 'learner-paced-v1',
    options.activityLifecycle === 'player-managed-v1' && options.executionPolicy === 'learner-paced-v1',
    needsMount,
  );
  const injection = '\n' + errorCaptureShim(options.documentRevision) + '\n' + STORAGE_SHIM + '\n' + syncShim + pyodideLoader + '\n' + iframeCss
    + (options.documentRevision ? interactiveFitShim(options.documentRevision) : '');

  const page = insertInteractiveHeadMarkup(runtimePatchedHtml, injection);
  // A sandboxed srcdoc has its own fetch and cannot inherit the page adapter.
  // Rewrite only root-relative, allowlisted runtime references, never third-party
  // URLs, unrelated document text or an already mapped path.
  const runtimeBase = browserAppUrl(INTERACTIVE_RUNTIME_BASE);
  const vendorBase = browserAppUrl('/vendor/interactive');
  const mapped = vendorBase === '/vendor/interactive' ? page : page.replace(
    /(["'`(=]\s*)\/vendor\/interactive(?=\/)/g,
    (_match, separator: string) => separator + vendorBase,
  );
  return runtimeBase === INTERACTIVE_RUNTIME_BASE ? mapped : mapped.replace(
    /(["'`(=]\s*)\/api\/openmaic\/interactive-runtime(?=\/)/g,
    (_match, separator: string) => separator + runtimeBase,
  );
}
