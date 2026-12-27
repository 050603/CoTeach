/**
 * Inlined in the sandbox, before any authored scripts. The registered adapter
 * owns the whole visible model. A snapshot never becomes a sequence of UI
 * events, especially for editors whose Run button must remain learner-owned.
 * Older documents retain their opt-in control map and sync-apply notification.
 */
export const interactiveStateBridge = String.raw`
  var adapter, waitingSnapshot, applying = false, pending = false, resetPending = false;
  var lastSent = '', lastApplied = '', lastRestored = '';
  var selector = '[data-sync], [data-sync-region] [name], [data-sync-region] input, [data-sync-region] select, [data-sync-region] textarea';
  // Unmarked classroom experiments often expose all their variables as
  // native controls. Never infer free text, submissions, buttons or files.
  // An authored sync list always takes precedence over automatic discovery.
  function controls() {
    var explicit = document.querySelectorAll(selector);
    if (explicit.length || !learnerPaced) return explicit;
    return document.querySelectorAll('select, input[type=range], input[type=radio], input[type=checkbox], input[type=number]');
  }
  function keyFor(el) {
    var key = el.getAttribute('data-sync') || el.id || el.name || el.getAttribute('data-var');
    if (learnerPaced && !el.id && !el.closest('[data-sync],[data-sync-region]') && el.name && (el.type === 'radio' || el.type === 'checkbox')) {
      return JSON.stringify([el.name, el.value]);
    }
    return key;
  }
  function resetButton() {
    if (adapter || !learnerPaced || document.querySelector(selector)) return;
    var buttons = document.querySelectorAll('[data-activity-reset]');
    var button = buttons[0];
    if (buttons.length === 1 && button.matches('button[type=button]:enabled') &&
        !button.closest('form,[data-activity-complete],[hidden],[inert]')) return button;
  }
  // When a native experiment has no model adapter, assigning default control
  // values cannot reset a private selection, trajectory or previous reading.
  // Forward only an actual reset, never infer one from a default value.
  function noteReset(e) {
    if (!applying && e.isTrusted && e.target.closest('button[data-activity-reset]') === resetButton()) {
      resetPending = e;
      scheduleBroadcast();
    }
  }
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
    if (!el.hasAttribute('data-sync') && (el.type === 'hidden' || el.closest('[hidden],[inert]'))) return false;
    return el.type !== 'password' && el.type !== 'file'
      && !/password|token|secret|credential|api.?key|one-time-code|cc-|passcode/i.test([el.id, el.name, el.autocomplete, el.getAttribute('data-sync'), el.getAttribute('data-var')].join(' '));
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
    controls().forEach(function (el) {
      var key = keyFor(el);
      if (!safeKey(key) || key === '__maicSnapshot' || key === '__maicReset' || !eligible(el)) return;
      var value = readControl(el);
      if (value) state[key] = value;
    });
    return Object.keys(state).length ? state : null;
  }
  function broadcast() {
    if (applying || waitingSnapshot) return;
    try {
      var state = collectState();
      var reset = resetPending && !adapter && !resetPending.defaultPrevented;
      resetPending = false;
      var stamp = snapshotJSON(state);
      if (!stamp) return;
      // A later frame may be scheduled by the player's reset acknowledgement.
      // Deduplicate by values so it cannot replace the reset with a plain edit.
      if (stamp === lastSent && !reset) return;
      if (reset) state.__maicReset = true;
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
    if (state.__maicReset === true) {
      var reset = resetButton();
      // Only the document's unique, non-submitting reset control. Applying
      // suppresses learner evidence, completion, and outgoing state events.
      if (reset) reset.click();
    }
    var fields = Array.from(controls()).filter(eligible);
    var changed = [], visibility = [];
    function write(el, s) {
      if (el.type === 'checkbox' || el.type === 'radio') {
        if (typeof s.checked === 'boolean') el.checked = s.checked;
      } else if (el.tagName === 'SELECT' && el.multiple && Array.isArray(s.values)) {
        Array.from(el.options).forEach(function (o) { o.selected = s.values.includes(o.value); });
      } else if ('value' in s) el.value = s.value;
    }
    fields.forEach(function (el) {
      var key = keyFor(el);
      var s = state[key];
      if (!safeKey(key) || !Object.hasOwn(state, key) || !s || typeof s !== 'object') return;
      if (/^(INPUT|SELECT|TEXTAREA|OUTPUT|PROGRESS)$/.test(el.tagName)) {
        var before = readControl(el);
        write(el, s);
        if (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) && (el.type !== 'radio' || el.checked)
            && JSON.stringify(before) !== JSON.stringify(readControl(el))) changed.push({ el, key, s });
      } else {
        if ('active' in s && s.class && s.class === el.getAttribute('data-sync-class') && !/\s/.test(s.class)) {
          el.classList.toggle(s.class, !!s.active);
        }
        ['pressed', 'selected', 'expanded', 'checked'].forEach(function (attr) {
          if (el.hasAttribute('aria-' + attr) && /^(true|false|mixed)$/.test(s[attr])) el.setAttribute('aria-' + attr, s[attr]);
        });
        if (el.matches('button[data-sync]') && typeof s.hidden === 'boolean') visibility.push([el, s.hidden]);
      }
    });
    // A registered document may receive an older control map. Restore values
    // silently and never invoke code bound to its input handlers.
    if (adapter) return;
    // Legacy model callbacks read their siblings, so first update every control.
    changed.forEach(function (field) {
      // Earlier listeners may redraw or overwrite their sibling controls.
      var el = field.el.isConnected ? field.el : Array.from(controls()).find(function (node) { return keyFor(node) === field.key; });
      if (!el || !eligible(el)) return;
      write(el, field.s);
      el.dispatchEvent(new window.Event('input', { bubbles: true }));
      el.dispatchEvent(new window.Event('change', { bubbles: true }));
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
      var stamp = snapshotJSON(state);
      if (!stamp) return;
      if (snapshot && 'version' in snapshot) {
        if (snapshot.version !== 1 || !(json = snapshotJSON(snapshot.value))) return;
        if (!adapter) { waitingSnapshot = state; return; }
      }
      if (stamp === lastApplied && JSON.stringify(collectState()) === lastRestored) return;
      applying = true;
      waitingSnapshot = null;
      resetPending = false;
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

// Compatibility for archived free-design drafts that reference the classroom
// API but have not yet been packaged with their own runtime. No UI or styling.
export const legacyMountBridge = String.raw`
  (function () {
    if (window.maic) return;
    var initial, current, render, stop, painting = false;
    function copy(value) {
      var json = snapshotJSON(value);
      if (!json) throw TypeError('Invalid activity state');
      return JSON.parse(json, function (_, v) {
        return v && typeof v === 'object' ? Object.freeze(v) : v;
      });
    }
    function paint(value, replace) {
      var active = !replace && document.activeElement;
      painting = true;
      try {
        if (replace && stop) stop();
        current = value;
        render(current);
        if (active && active.id && !active.isConnected && document.activeElement === document.body) {
          var next = document.getElementById(active.id);
          if (next && next.localName === active.localName && next.type === active.type && !next.disabled) next.focus({ preventScroll: true });
        }
      } finally { painting = false; }
    }
    function compatible(value) {
      return Object.keys(value).every(function (key) { return Object.hasOwn(initial, key); });
    }
    function restore(value) {
      if (compatible(value) && Object.keys(initial).length === Object.keys(value).length) paint(copy(value), true);
    }
    function mount(seed, draw, cancel) {
      if (initial || typeof draw !== 'function' || (cancel != null && typeof cancel !== 'function')) throw Error('Invalid activity mount');
      initial = copy(seed);
      render = draw;
      stop = cancel;
      paint(initial, false);
      if (!window.__maicSync.register({ capture: function () { return current; }, restore })) throw Error('Activity already registered');
    }
    function set(patch) {
      if (!initial || painting || window.__maicSync.restoring) return;
      var delta = copy(patch);
      if (!compatible(delta)) throw Error('Undeclared activity field');
      paint(copy({ ...current, ...delta }), false);
      scheduleBroadcast();
    }
    window.maic = Object.freeze({ mount, set, get state() { return current; } });
    document.addEventListener('click', function (e) {
      if (initial && e.isTrusted && !e.defaultPrevented && e.target.closest('button[data-activity-reset]:enabled')) {
        paint(initial, true);
        scheduleBroadcast();
      }
    }, true);
  })();
`;
