import { insertInteractiveHeadMarkup } from '@openmaic/generation/interactive-html';

// A self-contained script for the opaque lesson frame. patchHtmlForIframe
// prepends the player's sync and lifecycle shims ahead of this installation.
// Optional screen-space primitives. SVG and canvas both have a downward y
// axis. A zero-length vector never creates a spurious arrow at the origin.
const geometry = String.raw`
    map(x, a, b, c, d) {
      if (a === b) throw RangeError('Degenerate input range');
      return c + (x - a) / (b - a) * (d - c);
    },
    polar(cx, cy, r, degrees) {
      const angle = degrees * Math.PI / 180;
      return [cx + r * Math.cos(angle), cy + r * Math.sin(angle)];
    },
    arrow(x1, y1, x2, y2, size = 8) {
      const dx = x2 - x1, dy = y2 - y1, length = Math.hypot(dx, dy);
      if (!length || !Number.isFinite(length)) return '';
      const scale = Math.min(length, Math.abs(size)) / length;
      const x = dx * scale, y = dy * scale;
      return ['M', x1, y1, 'L', x2, y2, 'M', x2-x-y/2, y2-y+x/2, 'L', x2, y2, x2-x+y/2, y2-y-x/2].join(' ');
    },`;

function runtimeMarkup(grounded: boolean) {
  return String.raw`<script data-maic-free-design>
(() => {
  'use strict';
  const sync = window.__maicSync;
  let initial, state, render, stop, mounted = false, busy = false;
  let note, focus;
  const revealed = new Map();
  const record = v => v && typeof v === 'object' && !Array.isArray(v);

  // Preserve the projection bridge's plain JSON boundary. Never freeze the
  // author's data, call getters, truncate a patch or share mutable references.
  function snapshot(value) {
    let budget = 32768;
    function copy(v, depth) {
      if (--budget < 0 || depth > 12) throw Error('State exceeds the snapshot budget');
      if (v === null || typeof v === 'boolean' || Number.isFinite(v)) return v;
      if (typeof v === 'string' && (budget -= v.length) >= 0) return v;
      if (typeof v !== 'object' || Object.getOwnPropertySymbols(v).length) throw Error('Expected JSON state');
      const array = Array.isArray(v), keys = Object.keys(v), result = array ? [] : {};
      if (array ? v.length > 2000 || keys.length !== v.length :
          keys.length > 500 || ![null, Object.prototype].includes(Object.getPrototypeOf(v))) throw Error('Invalid state container');
      if (Object.getOwnPropertyNames(v).length !== keys.length + Number(array)) throw Error('Invalid state fields');
      keys.forEach((key, index) => {
        const property = Object.getOwnPropertyDescriptor(v, key);
        if (!key || key.length > 128 || ['constructor','prototype','__proto__'].includes(key)
          || (array && key !== String(index)) || !('value' in property)) throw Error('Invalid state key');
        result[key] = copy(property.value, depth + 1);
      });
      return Object.freeze(result);
    }
    if (!record(value) || !Object.keys(value).length) throw Error('Expected a nonempty state object');
    const data = copy(value, 1);
    if (new Blob([JSON.stringify(data)]).size > 32768) throw Error('State exceeds 32 KiB');
    return data;
  }
  function paint(next, replace) {
    busy = true;
    try {
      if (replace) {
        if (stop) stop();
        focus?.cancel();
        note?.remove();
        for (const [el, hidden] of revealed) {
          el.removeAttribute('data-maic-revealed');
          if (hidden !== null) el.setAttribute('hidden', hidden);
        }
        revealed.clear();
      }
      const active = !replace && document.activeElement;
      state = next;
      render(state);
      // A synchronous redraw can replace the focused control. Preserve keyboard
      // navigation if the renderer did not deliberately move focus elsewhere.
      if (active && active.id && !active.isConnected && document.activeElement === document.body
        && active.matches('input,select,button,textarea')) {
        const control = document.getElementById(active.id);
        if (control && control.localName === active.localName && control.type === active.type
          && !control.disabled) control.focus({ preventScroll: true });
      }
    } finally { busy = false; }
  }
  function restore(value) {
    const next = snapshot(value);
    const fields = Object.keys(initial);
    if (fields.length !== Object.keys(next).length || !fields.every(k => Object.hasOwn(next, k))) return;
    paint(next, true);
  }
  function set(patch) {
    if (!mounted) throw Error('Call maic.mount before maic.set');
    if (busy || sync?.restoring) return;
    const delta = snapshot(patch);
    if (Object.keys(delta).some(k => !Object.hasOwn(initial, k))) throw Error('Undeclared state field');
    paint(snapshot({ ...state, ...delta }), false);
    sync?.changed();
  }
  function mount(seed, draw, cancel) {
    if (initial || typeof draw !== 'function' || (cancel != null && typeof cancel !== 'function')) throw Error('Invalid maic.mount');
    initial = snapshot(seed);
    render = draw;
    stop = cancel;
    paint(initial, false);
    if (sync && !sync.register({ capture: () => state, restore })) throw Error('Sync adapter already registered');
    mounted = true;
  }
  Object.defineProperty(window, 'maic', { value: Object.freeze({ mount, set,${grounded ? geometry : ''} get state() { return state; } }) });
  // Waiting for a paint here races the player's resize/status-ready check.
  window.addEventListener('load', () => {
    if (!mounted || (!sync && window !== window.parent)) throw Error('maic.mount did not initialize the lesson');
  }, { once: true });
  document.addEventListener('click', e => {
    if (!mounted || !e.isTrusted || e.defaultPrevented || !e.target.closest('button[type=button][data-activity-reset]:enabled')) return;
    paint(initial, true);
    sync?.changed();
  }, true);
  window.addEventListener('message', e => {
    const d = e.data;
    if (!mounted || e.source !== window.parent || !record(d)) return;
    if (d.type === 'SET_WIDGET_STATE') {
      if (!record(d.state)) return;
      const patch = Object.fromEntries(Object.keys(initial).filter(k => Object.hasOwn(d.state, k)).map(k => [k, d.state[k]]));
      if (!Object.keys(patch).length) return;
      try { snapshot(patch); } catch { return; }
      set(patch);
      return;
    }
    if (!['HIGHLIGHT_ELEMENT','ANNOTATE_ELEMENT','REVEAL_ELEMENT'].includes(d.type)
      || typeof d.target !== 'string' || d.target.length > 512) return;
    let el = document.getElementById(d.target);
    try { el ||= document.querySelector(d.target); } catch { return; }
    if (!el || !document.body.contains(el) || el === document.body ||
      el.closest('script,style,template,iframe,object,form,input[type=hidden],[data-activity-reset],[data-activity-complete]')) return;
    if (d.type === 'REVEAL_ELEMENT') {
      if (!revealed.has(el)) revealed.set(el, el.getAttribute('hidden'));
      el.removeAttribute('hidden');
      el.setAttribute('data-maic-revealed', '');
    }
    el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    if (d.type === 'ANNOTATE_ELEMENT' && typeof d.content === 'string') {
      note?.remove();
      const label = note = document.createElement('aside');
      label.setAttribute('role', 'status');
      label.textContent = d.content.slice(0, 512);
      label.style.cssText = 'position:fixed;z-index:2147483646;max-width:min(26em,92vw);max-height:40vh;overflow:auto;overflow-wrap:anywhere;padding:8px 12px;box-sizing:border-box;background:#15345b;color:white;font:16px/1.5 system-ui;border-radius:8px;pointer-events:none';
      document.body.append(label);
      const box = el.getBoundingClientRect();
      label.style.left = Math.max(0, Math.min(box.left, innerWidth - label.offsetWidth)) + 'px';
      label.style.top = Math.max(0, Math.min(box.bottom, innerHeight - label.offsetHeight)) + 'px';
      setTimeout(() => label.remove(), 4000);
    } else {
      focus?.cancel();
      focus = el.animate([{ outline: '3px solid #e76800', outlineOffset: '2px' }], 1800);
    }
  });
})();
</script><style data-maic-free-design>
[data-maic-revealed] { display:revert!important; visibility:visible!important; opacity:1!important }
</style>`;
}

export function installFreeDesignRuntime(html: string, grounded = false): string {
  const runtime = runtimeMarkup(grounded);
  return html.includes(runtime) ? html : insertInteractiveHeadMarkup(html, runtime);
}
