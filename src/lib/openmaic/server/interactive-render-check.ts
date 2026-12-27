/**
 * Runs inside the same offline, opaque iframe as the mount check. Inspect the
 * rendered DOM, never source strings (which may be code or worked examples).
 * Keep layout observations advisory. A page can intentionally clip artwork.
 */
export function inspectRenderedInteraction() {
  let invalidGeometry = 0;
  let invalidReadouts = 0;
  let outsidePanel = false;
  let overlappingLabels = false;
  const labels: DOMRect[] = [];
  const nonfinite = /(?:NaN|[+-]?Infinity)/;
  const geometry = /^(?:[cd]?x[12]?|[cd]?y[12]?|r[xy]?|width|height|d|points|transform|viewBox|stroke-width)$/i;
  const nodes = document.querySelectorAll('svg, svg *, output, [role="status"], [aria-live]');
  for (let i = 0; i < Math.min(4000, nodes.length); i++) {
    const node = nodes[i];
    if (node.closest('defs, clipPath, mask, marker, pattern, symbol, [hidden], [inert], pre, code')) continue;
    if (node instanceof SVGElement && Array.from(node.attributes).some(a => geometry.test(a.name) && nonfinite.test(a.value))
      && node.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true })) invalidGeometry++;
    if (!(node instanceof SVGTextElement) && !node.matches('output, [role="status"], [aria-live]')) continue;
    if (!node.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true })) continue;
    if (/(?:^|[^\w])NaN(?:$|[^\w])/.test(node.textContent ?? '')) invalidReadouts++;
    if (!(node instanceof SVGTextElement) || labels.length >= 120) continue;
    const box = node.getBoundingClientRect();
    if (!box.width || !box.height) continue;
    // Only a substantial overlap of two rendered text runs. Ordinary label
    // baselines, intersections with axes and touching boxes don't count.
    for (const prior of labels) {
      const dx = Math.min(prior.right, box.right) - Math.max(prior.left, box.left);
      const dy = Math.min(prior.bottom, box.bottom) - Math.max(prior.top, box.top);
      if (dx > 0.35 * Math.min(prior.width, box.width) && dy > 0.65 * Math.min(prior.height, box.height)) {
        overlappingLabels = true;
      }
    }
    labels.push(box);
    const panel = node.parentElement?.firstElementChild;
    if (!(panel instanceof SVGRectElement)) continue;
    const bounds = panel.getBoundingClientRect();
    if (bounds.width > 4 * box.height && bounds.height >= box.height && box.top >= bounds.top && box.bottom <= bounds.bottom
      && box.left >= bounds.left && box.left < bounds.right && box.right > bounds.right + Math.max(5, box.height / 2)) outsidePanel = true;
  }
  return { invalidGeometry, invalidReadouts, outsidePanel, overlappingLabels };
}

/** A bounded, disposable probe. Never click authored buttons, submit data,
 * invent free text, change the saved document or handle user input. */
export function exerciseNumericControl() {
  const controls = document.querySelectorAll('input[type=range],select:not([multiple])');
  for (const control of Array.from(controls).slice(0, 20)) {
    if (control.matches(':disabled,[readonly]') || control.closest('[hidden],[inert],form')
      || !control.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true })) continue;
    const before = (control as HTMLInputElement | HTMLSelectElement).value;
    if (control instanceof HTMLInputElement) {
      if (control.step === 'any') continue;
      control.stepUp();
      if (control.value === before) control.stepDown();
    } else if (control instanceof HTMLSelectElement) {
      const other = Array.from(control.options).find(o => !o.matches(':disabled') && !o.hidden && o.value && o.value !== before);
      if (other) control.selectedIndex = other.index;
    } else continue;
    if (control.value === before) continue;
    control.dispatchEvent(new Event('input', { bubbles: true }));
    control.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }
  return false;
}

/** Choose a small set of visible, enabled controls in the throwaway player.
 * Don't type guesses, submit a form, follow a link or assume where a student
 * should click on a custom drawing. Buttons are a fallback, not evidence of
 * free manipulation. The resulting indices are local to this frame. */
export function interactionCandidates(nodes: Element[]) {
  const candidates = [];
  for (const [index, node] of nodes.slice(0, 60).entries()) {
    if (!(node instanceof HTMLInputElement || node instanceof HTMLSelectElement || node instanceof HTMLButtonElement)
      || node.form || node.closest('a,form,[form],[hidden],[inert],[aria-disabled=true]')
      || node.matches(':disabled,[readonly]') || !node.getClientRects().length
      || !node.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true })) continue;
    if (node instanceof HTMLButtonElement) {
      if (node.type === 'reset' || node.hasAttribute('formaction')) continue;
      candidates.push({ index, control: 'button' as const, key: '' });
    } else if (node instanceof HTMLSelectElement) {
      const choices = Array.from(node.options).filter(o => !o.matches(':disabled,[hidden]'));
      if (choices.length < 2 || node.multiple) continue;
      candidates.push({ index, control: 'select' as const,
        key: choices.at(-1)?.selected ? 'ArrowUp' : 'ArrowDown' });
    } else if (node.type === 'checkbox') {
      candidates.push({ index, control: 'checkbox' as const, key: 'Space' });
    } else if (node.type === 'range' || node.type === 'number') {
      if (!Number.isFinite(node.valueAsNumber)) continue;
      const max = node.max ? Number(node.max) : node.type === 'range' ? 100 : Infinity;
      candidates.push({ index, control: node.type as 'range' | 'number',
        key: node.valueAsNumber >= max ? 'ArrowDown' : 'ArrowUp' });
    }
  }
  const inputs = candidates.filter(c => c.control !== 'button');
  return inputs.length ? inputs.slice(0, 2) : candidates.slice(0, 1);
}

/** Bounded samples, never the lesson text, screenshots or the observation
 * payload, leave the opaque frame. A changed control value alone is not a
 * response. No attempt is made to infer the meaning of a canvas pixel. */
export function sampleInteraction() {
  function digest(text: string) {
    let hash = 0;
    for (let i = 0; i < text.length; i++) hash = Math.imul(hash, 31) + text.charCodeAt(i) | 0;
    return hash;
  }
  let graphic = '';
  let readout = '';
  let observation = '';
  const nodes = document.querySelectorAll('script[data-maic-observation], canvas, svg, svg *, output, [aria-live], [role=status]');
  for (let i = 0; i < Math.min(nodes.length, 2500); i++) {
    const el = nodes[i];
    if (el instanceof HTMLScriptElement) {
      observation += (el.textContent ?? '').slice(0, 32_768 - observation.length);
      continue;
    }
    if (el.closest('defs,clipPath,marker,mask,pattern,symbol,[hidden],[inert],button,pre,code')
      || !el.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true })) continue;
    if (el.matches('output,[aria-live],[role=status],text')) {
      if (readout.length < 8192) readout += (el.textContent ?? '').slice(0, 256) + '\n';
    } else if (el instanceof SVGGraphicsElement && graphic.length < 65536) {
      for (const a of Array.from(el.attributes)) {
        if (/^(?:[cd]?x[12]?|[cd]?y[12]?|r[xy]?|width|height|d|points|transform|viewBox|fill|stroke|opacity)$/i.test(a.name)) {
          graphic += a.name + '=' + a.value.slice(0, 256) + ';';
        }
      }
    } else if (el instanceof HTMLCanvasElement && el.width && el.height && graphic.length < 65536) {
      try {
        // Read a downsampled copy. Calling getContext on the author's own
        // canvas can lock it to the wrong renderer before a deferred draw.
        const copy = document.createElement('canvas');
        copy.width = copy.height = 48;
        const ctx = copy.getContext('2d');
        if (!ctx) continue;
        ctx.drawImage(el, 0, 0, 48, 48);
        graphic += String.fromCharCode(...ctx.getImageData(0, 0, 48, 48).data);
      } catch { /* Tainted or detached canvas. Leave the probe inconclusive. */ }
    }
  }
  return { graphic: digest(graphic), readout: digest(readout), observation: digest(observation) };
}
