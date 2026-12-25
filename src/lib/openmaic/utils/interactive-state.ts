/**
 * Inlined in the sandbox, before any authored scripts. The registered adapter
 * owns the whole visible model. A snapshot never becomes a sequence of UI
 * events, especially for editors whose Run button must remain learner-owned.
 * Older documents retain their opt-in control map and sync-apply notification.
 */
export const interactiveStateBridge = String.raw`
  var adapter, waitingSnapshot, applying = false, pending = false;
  var lastSent = '', lastApplied = '', lastRestored = '';
  var selector = '[data-sync], [data-sync-region] [name], [data-sync-region] input, [data-sync-region] select, [data-sync-region] textarea';
  function safeKey(key) {
    return key && key.length <= 128 && key !== '__proto__' && key !== 'constructor' && key !== 'prototype';
  }
  // Match projection JSON constraints. Reject unsupported, cyclic or oversized
  // models atomically instead of silently dropping a field or truncating code.
  function snapshotJSON(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.keys(value).length) return '';
    var remaining = 32768;
    function valid(v, depth) {
      if (--remaining < 0 || depth > 12) return false;
      if (v === null || typeof v === 'boolean') return true;
      if (typeof v === 'number') return Number.isFinite(v);
      if (typeof v === 'string') return (remaining -= v.length) >= 0;
      if (typeof v !== 'object' || Object.getOwnPropertySymbols(v).length) return false;
      var keys = Object.keys(v);
      var array = Array.isArray(v);
      if (Object.getOwnPropertyNames(v).length !== keys.length + (array ? 1 : 0)) return false;
      if (array) {
        if (v.length > 2000 || keys.length !== v.length) return false;
      } else {
        var proto = Object.getPrototypeOf(v);
        if (keys.length > 500 || (proto !== null && Object.getPrototypeOf(proto) !== null)) return false;
      }
      return keys.every(function (k, index) {
        var d = Object.getOwnPropertyDescriptor(v, k);
        return (!array || k === String(index)) && safeKey(k) && d && 'value' in d && valid(d.value, depth + 1);
      });
    }
    if (!valid(value, 1)) return '';
    var json = JSON.stringify(value);
    return json.length <= 32768 && new window.Blob([json]).size <= 32768 ? json : '';
  }
  function eligible(el) {
    if (!el.hasAttribute('data-sync') && (el.type === 'hidden' || el.closest('[hidden]'))) return false;
    return el.type !== 'password' && el.type !== 'file'
      && !/password|token|secret|credential|api.?key/i.test([el.id, el.name, el.autocomplete, el.getAttribute('data-sync')].join(' '));
  }
  function readControl(el) {
    if (el.type === 'checkbox' || el.type === 'radio') return { checked: el.checked, value: el.value };
    if (el.tagName === 'SELECT' && el.multiple) return { value: el.value, values: Array.from(el.selectedOptions, function (o) { return o.value; }) };
    if (/^(INPUT|SELECT|TEXTAREA|OUTPUT|PROGRESS)$/.test(el.tagName)) return { value: el.value };
    var result = {}, cls = el.getAttribute('data-sync-class');
    if (cls && !/\s/.test(cls)) { result.active = el.classList.contains(cls); result.class = cls; }
    ['pressed', 'selected', 'expanded', 'checked'].forEach(function (key) {
      var value = el.getAttribute('aria-' + key);
      if (value !== null) result[key] = value;
    });
    if (Object.keys(result).length) {
      if (el.tagName === 'BUTTON') result.hidden = el.hidden;
      return result;
    }
  }
  function collectState() {
    if (adapter) {
      var json = snapshotJSON(adapter.capture());
      return json ? { __maicSnapshot: { version: 1, value: JSON.parse(json) } } : null;
    }
    var state = Object.create(null);
    document.querySelectorAll(selector).forEach(function (el) {
      var key = el.getAttribute('data-sync') || el.id || el.name;
      if (!safeKey(key) || !eligible(el)) return;
      var value = readControl(el);
      if (value) state[key] = value;
    });
    return Object.keys(state).length ? state : null;
  }
  function broadcast() {
    if (applying || waitingSnapshot) return;
    try {
      var state = collectState();
      if (!state) return;
      var stamp = JSON.stringify(state);
      if (stamp === lastSent) return;
      postState(state);
      lastSent = stamp;
    } catch (ignored) { /* A failed capture must not replace the last good state. */ }
  }
  function scheduleBroadcast() {
    if (applying || pending) return;
    pending = true;
    // A slow or background projector can suspend animation frames entirely.
    // Coalesce changes until the first frame or the bounded fallback, once.
    var frame, timer, flushed = false;
    function flush() {
      if (flushed) return;
      flushed = true;
      window.clearTimeout(timer);
      window.cancelAnimationFrame(frame);
      pending = false;
      broadcast();
    }
    timer = window.setTimeout(flush, 120);
    frame = window.requestAnimationFrame(flush);
  }
  function restoreControls(state) {
    var controls = Array.from(document.querySelectorAll(selector));
    var changed = [], visibility = [];
    Object.keys(state).forEach(function (key) {
      var s = state[key];
      if (!safeKey(key) || !s || typeof s !== 'object') return;
      var el = controls.find(function (node) { return node.getAttribute('data-sync') === key; })
        || controls.find(function (node) { return node.id === key || node.name === key; });
      if (!el || !eligible(el)) return;
      if (typeof s.checked === 'boolean' && (el.type === 'checkbox' || el.type === 'radio')) {
        el.checked = s.checked;
      } else if (el.tagName === 'SELECT' && el.multiple && Array.isArray(s.values)) {
        Array.from(el.options).forEach(function (o) { o.selected = s.values.includes(o.value); });
      } else if ('value' in s && /^(INPUT|SELECT|TEXTAREA|OUTPUT|PROGRESS)$/.test(el.tagName)) {
        el.value = s.value;
      } else {
        if ('active' in s && s.class && s.class === el.getAttribute('data-sync-class') && !/\s/.test(s.class)) {
          el.classList.toggle(s.class, !!s.active);
        }
        ['pressed', 'selected', 'expanded', 'checked'].forEach(function (attr) {
          if (el.hasAttribute('aria-' + attr) && /^(true|false|mixed)$/.test(s[attr])) el.setAttribute('aria-' + attr, s[attr]);
        });
        if (el.matches('button[data-sync]') && typeof s.hidden === 'boolean') visibility.push([el, s.hidden]);
      }
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) changed.push(el);
    });
    // A registered document may receive an older control map. Restore values
    // silently and never invoke code bound to its input handlers.
    if (adapter) return;
    // Legacy model callbacks read their siblings, so first update every control.
    changed.forEach(function (el) {
      el.dispatchEvent(new window.Event('change', { bubbles: true }));
      el.dispatchEvent(new window.Event('input', { bubbles: true }));
    });
    window.dispatchEvent(new window.CustomEvent('sync-apply', { detail: state }));
    // Some saved activities listen to the older message form instead.
    window.dispatchEvent(new window.MessageEvent('message', { source: window.parent, data: { type: 'sync-apply', state: state } }));
    visibility.forEach(function (entry) { entry[0].hidden = entry[1]; });
  }
  function applyState(state) {
    if (applying || !state || typeof state !== 'object' || Array.isArray(state) || !Object.keys(state).length) return;
    try {
      var snapshot = state.__maicSnapshot, json;
      if (snapshot && 'version' in snapshot) {
        if (snapshot.version !== 1 || !(json = snapshotJSON(snapshot.value))) return;
        if (!adapter) { waitingSnapshot = state; return; }
      }
      var stamp = JSON.stringify(state);
      if (stamp === lastApplied && JSON.stringify(collectState()) === lastRestored) return;
      applying = true;
      waitingSnapshot = null;
      if (json) adapter.restore(JSON.parse(json));
      else restoreControls(state);
      lastApplied = stamp;
      lastRestored = lastSent = JSON.stringify(collectState());
    } catch (ignored) { /* Invalid or incompatible snapshots are never executed. */ }
    finally { applying = false; }
  }
  var resetEvent;
  window.__maicSync = Object.freeze({
    get restoring() { return applying || !!resetEvent?.eventPhase; },
    get registered() { return !!adapter; },
    register: function (hooks) {
      if (adapter || !hooks || typeof hooks.capture !== 'function' || typeof hooks.restore !== 'function') return false;
      adapter = hooks;
      if (waitingSnapshot) applyState(waitingSnapshot);
      else scheduleBroadcast();
      return true;
    },
    changed: scheduleBroadcast
  });
`;
