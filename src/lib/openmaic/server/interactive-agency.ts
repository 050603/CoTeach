import { isSingleSlotSelection } from '../generation/single-slot-selection';

// Playwright serializes this function into the sandbox. Keep labels, control
// values and DOM references there. Only a fixed evidence category may leave.
export function createAgencyObserver({ safe, advance, subjectExperience }: {
  safe: string; advance: string; subjectExperience?: boolean;
}) {
  const next = new RegExp(advance, 'iu');
  const previous = /^(?:上一(?:步|段|阶段|帧)|previous (?:step|segment|stage|frame))$/iu;
  const surface = {
    // A step or a selector can be a useful lens on one persistent figure.
    // Compare rendered shapes, not text, element ids, button icons, page
    // offsets or an SVG's mere presence. Keep all measurements in the frame.
    figures() {
      const snapshots = new Map<SVGSVGElement, string>();
      const visible = { checkOpacity: true, checkVisibilityCSS: true };
      const looping = new Set(document.getAnimations().filter(a => a.effect?.getTiming().iterations === Infinity)
        .map(a => (a.effect as KeyframeEffect).target));
      let remaining = 384;
      for (const svg of Array.from(document.querySelectorAll('svg')).slice(0, 16)) {
        if (svg.ownerSVGElement || svg.closest('button,[role=button],[role=tab],nav,[role=progressbar],form,[data-maic-feedback]')
          || !svg.checkVisibility(visible)) continue;
        const box = svg.getBoundingClientRect();
        if (box.width < 120 || box.height < 70) continue;
        const shapes = svg.querySelectorAll<SVGGraphicsElement>('path,line,polyline,polygon,circle,rect,ellipse,use,image');
        if (shapes.length > remaining) break;
        remaining -= shapes.length;
        const parts = [];
        for (const shape of shapes) {
          if (shape.closest('defs,marker,clipPath,mask,pattern,symbol,[role=button],[role=progressbar]')
            || !shape.checkVisibility(visible) || shape.querySelector('animate,animateTransform,animateMotion')) continue;
          const rect = shape.getBoundingClientRect();
          if (!rect.width && !rect.height) continue;
          const paint = getComputedStyle(shape);
          const matrix = shape.getCTM();
          if (!shape.matches('use,image') && (paint.fill === 'none' || paint.fillOpacity === '0' || shape.matches('line'))
            && (paint.stroke === 'none' || paint.strokeWidth === '0px' || paint.strokeOpacity === '0')) continue;
          let opacity = looping.has(shape) ? 0 : Number(paint.opacity);
          for (let p = shape.parentNode; p instanceof SVGElement && p !== svg; p = p.parentNode) {
            if (looping.has(p)) { opacity = 0; break; }
            opacity *= Number(getComputedStyle(p).opacity);
          }
          if (!opacity) continue;
          parts.push([shape.localName, paint.fill, paint.stroke, paint.strokeWidth, paint.fillOpacity,
            paint.strokeOpacity, opacity, matrix && [matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f],
            ...['d', 'points', 'x', 'y', 'x1', 'x2', 'y1', 'y2', 'cx', 'cy', 'rx', 'ry', 'r', 'width', 'height', 'href']
              .map(name => shape.getAttribute(name)?.slice(0, 2048))]);
        }
        snapshots.set(svg, JSON.stringify(parts));
      }
      return snapshots;
    },
    changed(before: Map<SVGSVGElement, string> | undefined) {
      if (!before?.size) return false;
      for (const [svg, current] of surface.figures()) {
        if (before.has(svg) && before.get(svg) !== current) return true;
      }
      return false;
    },
    read() {
      const interactive = 'button,select,textarea,input:not([type=hidden]),[contenteditable]:not([contenteditable=false]),'
        + '[role=button],[role=slider],[role=tab],[role=textbox],[role=spinbutton],[draggable=true],'
        + '[onclick],canvas,video,iframe,.CodeMirror,.monaco-editor,svg [tabindex]:not([role=img],[role=group])';
      const elements = document.querySelectorAll(interactive);
      if (elements.length > 128) return;
      const choices: HTMLSelectElement[] = [], toggles: HTMLButtonElement[] = [], tabs: Element[] = [];
      let navigation = false;
      for (const el of elements) {
        if (el.closest('[data-activity-reset],[data-activity-complete]') ||
          !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
        if (el.matches(':is([role=tab],[aria-expanded])[aria-controls]')) {
          const panel = document.getElementById(el.getAttribute('aria-controls')!);
          if (!panel || panel.matches(interactive) || panel.querySelector(interactive)) return;
          tabs.push(el);
          continue;
        }
        if (el instanceof HTMLButtonElement && (next.test(el.innerText.trim()) || previous.test(el.innerText.trim()))) {
          navigation = true;
          continue;
        }
        // Unknown controls, continuous inputs, multiple simultaneous choices,
        // drawing surfaces and editors are not evidence of a slideshow.
        if (!el.matches(safe)) return;
        if (el instanceof HTMLSelectElement && !el.multiple && el.options.length > 1) choices.push(el);
        else if (el instanceof HTMLButtonElement && el.matches('button[type=button]:is([aria-pressed=true],[aria-pressed=false])')) {
          toggles.push(el);
        } else return;
      }
      if (!choices.length && !tabs.length && !toggles.length && navigation) return { kind: 'steps' as const };
      if (choices.length === 1 && !tabs.length && !toggles.length) return { kind: 'preset' as const };
      if (choices.length || navigation) return;
      if (!toggles.length && tabs.length > 1) {
        const group = tabs[0].closest('[role=tablist]');
        const singleTab = group && group.getAttribute('aria-multiselectable') !== 'true'
          && tabs.every(el => el.matches('[role=tab]') && el.closest('[role=tablist]') === group)
          && tabs.filter(el => el.matches('[aria-selected=true]')).length === 1;
        const hotspots = tabs.every(el => el.matches('[aria-expanded]'))
          && new Set(tabs.map(el => el.getAttribute('aria-controls'))).size === tabs.length;
        if (singleTab || hotspots) return { kind: 'tabs' as const, tabs };
      }
      if (!tabs.length && toggles.length > 1 && toggles.every(el => el.parentElement === toggles[0].parentElement)) {
        const pressed = toggles.filter(el => el.matches('[aria-pressed=true]'));
        if (pressed.length <= 1) return { kind: 'buttons' as const, toggles, active: pressed[0] };
      }
    },
  };
  const initial = surface.read();
  const figures = subjectExperience && initial ? surface.figures() : undefined;
  let intermediateChange = false;
  return {
    sampleStep() { intermediateChange ||= surface.changed(figures); },
    observed({ operated, advanced }: { operated: boolean; advanced: boolean }) {
      const now = surface.read();
      if (!initial || !now || initial.kind !== now.kind) return;
      if (intermediateChange || surface.changed(figures)) return 'figure' as const;
      if (now.kind === 'tabs') return figures?.size ? 'confirm' as const : 'tabs' as const;
      if (now.kind === 'steps' && advanced) return 'steps' as const;
      if (now.kind === 'preset' && operated) return 'preset' as const;
      if (initial.kind === 'buttons' && now.kind === 'buttons' && operated && now.active && now.active !== initial.active
        && now.toggles.length === initial.toggles.length && now.toggles.every((el, i) => el === initial.toggles[i])) {
        return initial.active ? 'exclusive' as const : 'confirm' as const;
      }
    },
    // Only after the normal reset and replay audit has finished. With no
    // initial selection, one active button could still allow combinations.
    async confirm() {
      // A safe tab can focus or reveal a layer in the main figure. Probe it
      // only after the runtime verdict, against a fresh same-viewport baseline.
      if (initial?.kind === 'tabs' && subjectExperience) {
        const tab = initial.tabs.find(el => el.matches('button[type=button]:is([aria-selected=false],[aria-expanded=false])')
          && el.matches(safe) && el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }));
        if (!(tab instanceof HTMLButtonElement)) return;
        const before = surface.figures();
        if (!before.size) return;
        tab.click();
        await new Promise(resolve => setTimeout(resolve, 70));
        if (!surface.changed(before)) return 'tabs' as const;
        return;
      }
      if (initial?.kind !== 'buttons') return;
      const beforeClick = subjectExperience ? surface.figures() : undefined;
      for (const button of initial.toggles.slice(0, 2)) {
        const before = surface.read();
        if (before?.kind !== 'buttons' || !before.toggles.includes(button)) return;
        if (before.active !== button) button.click();
        const after = surface.read();
        if (after?.kind !== 'buttons' || after.active !== button || surface.changed(beforeClick)) return;
      }
      return 'exclusive' as const;
    },
  };
}

export const agencyReview = {
  singleSlot: '设计中只有一组给定对象和一个放置位置，逐个替换可能仍等同于单选',
  steps: '只观察到按顺序查看预设步骤',
  preset: '只观察到通过一个选择器切换预设条件',
  tabs: '可见控件只指向已有的内容面板',
  exclusive: '点选另一项会替换原选择，未观察到其他可组合的操作',
};

export type AgencyConcern = keyof typeof agencyReview;

export function plannedAgencyConcern(widget: unknown): AgencyConcern | undefined {
  return isSingleSlotSelection(widget) ? 'singleSlot' : undefined;
}
