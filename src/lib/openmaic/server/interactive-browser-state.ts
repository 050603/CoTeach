// Serialized into the sandbox by Playwright. Keep all controls, lesson text,
// geometry and successive readings there. Only comparison flags cross back.
export function createStateObserver() {
  const unstable = new Set<string>();
  const view = { read() {
    const values = new Map<string, string>();
    const visible = { checkOpacity: true, checkVisibilityCSS: true };
    const nodes = document.querySelectorAll(
      'input[type=checkbox],input[type=range],select:not([multiple]),button[aria-pressed],'
      + 'output,dd,[data-maic-bind],svg :is(text,path,line,polyline,polygon,circle,rect,ellipse,use,image)',
    );
    const animated = new Set(document.getAnimations().map(a => (a.effect as KeyframeEffect | null)?.target));
    const declared = !!document.querySelector('[data-sync],[data-sync-region]')
      || !!(window as unknown as { __maicSync?: { registered?: boolean } }).__maicSync?.registered;
    for (let i = 0; i < Math.min(nodes.length, 512); i++) {
      const el = nodes[i];
      if (el.closest('defs,marker,clipPath,mask,pattern,symbol,time,[role=timer],[role=progressbar],'
        + '[data-timer],[data-clock],[data-maic-feedback],form,[data-assessment],[data-question],[data-quiz]')) continue;
      let moving = false;
      for (let parent: Element | null = el; parent; parent = parent.parentElement) {
        if (animated.has(parent)) { moving = true; break; }
      }
      const key = el.localName + (el.id ? '#' + el.id : ':' + i);
      if (moving) { unstable.add(key); continue; }
      if (!el.checkVisibility(visible)) continue;
      if (el instanceof HTMLSelectElement || el instanceof HTMLInputElement) {
        values.set(key, el instanceof HTMLInputElement && el.type === 'checkbox' ? String(el.checked) : el.value);
      } else if (el instanceof HTMLButtonElement) {
        values.set(key, el.getAttribute('aria-pressed')!);
      } else if (el instanceof SVGGraphicsElement && el.localName !== 'text' && el.localName !== 'tspan') {
        // checkVisibility alone returns true for SVG children of display:none groups.
        const box = el.getBoundingClientRect();
        if (!(box.width || box.height) || el.querySelector('animate,animateTransform,animateMotion')) continue;
        // Compare leaf paint and intrinsic geometry only. Scroll positions,
        // wrapper decoration, focus, viewBox resizing and clocks are not state.
        const paint = getComputedStyle(el);
        values.set(key, JSON.stringify([paint.fill, paint.stroke, paint.strokeWidth, paint.strokeDasharray,
          paint.opacity, ...['d','points','x','y','x1','x2','y1','y2','cx','cy','r','rx','ry','width','height','transform','href']
            .map(name => el.getAttribute(name)?.slice(0, 2048))]));
      } else {
        const value = el.textContent?.trim().slice(0, 256);
        if (!value || /\d{1,2}:\d{2}/u.test(value)) continue;
        // Plain status containers can hold a reset notice, elapsed time or
        // comparison history. Use scalar readings and explicit output mirrors.
        if (el.matches('dd') && !/^[+−-]?\d+(?:[.,]\d+)?\s*[%°\p{L}]{0,5}$/u.test(value)) continue;
        values.set(key, value);
      }
    }
    return { values, declared };
  } };
  let prior = view.read();
  const before = new Map<string, string>(), operated = new Map<string, string>(), reset = new Map<string, string>();
  return (phase: 'sample' | 'before' | 'operated' | 'reset' | 'replay') => {
    const current = view.read();
    if (phase === 'sample') { prior = current; return; }
    const values = current.values;
    for (const key of new Set([...prior.values.keys(), ...values.keys()])) {
      if (prior.values.get(key) !== values.get(key)) unstable.add(key);
    }
    const target = phase === 'before' ? before : phase === 'operated' ? operated : phase === 'reset' ? reset : null;
    if (target) {
      target.clear();
      for (const [key, value] of values) target.set(key, value);
    }
    let changed = false, residue = false, comparable = false, mismatch = false;
    const keys = new Set([...before.keys(), ...operated.keys()]);
    for (const key of keys) {
      if (unstable.has(key) || before.get(key) === operated.get(key)) continue;
      changed = true;
      if (reset.get(key) === operated.get(key)) { residue = true; continue; }
      comparable = true;
      if (phase === 'replay' && values.get(key) !== operated.get(key)) mismatch = true;
    }
    return { declared: current.declared, changed, residue, comparable, mismatch };
  };
}
