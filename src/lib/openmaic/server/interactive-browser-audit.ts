import path from 'node:path';
import { chromium, type Browser, type Frame, type Route } from 'playwright-core';
import { INTERACTIVE_RUNTIME_VERSIONS } from '@/lib/browser/runtime-asset-versions';
import { measureGenerationPhase } from '@/lib/course-generation/performance';
import { withGenerationResource } from '@/lib/course-generation/scheduling-controller';
import { patchHtmlForIframe } from '../utils/iframe';
import { createStateObserver } from './interactive-browser-state';
import { type AgencyConcern, createAgencyObserver } from './interactive-agency';
import type { Action } from '../types/action';
import type { GeneratedInteractiveContent } from '../types/generation';

const origin = 'https://interactive-check.invalid';
const runtimeRoots = new Map([['three', 'three'], ['codemirror', 'codemirror'], ['katex', 'katex/dist'],
  ['pyodide', 'pyodide'], ['monaco', 'monaco-editor/min/vs']]);

// No server requests, credentials, app routes, CDN fallbacks or optional wheel
// downloads. The only readable paths are versioned public runtime assets.
export function localInteractiveAsset(url: string) {
  const parsed = new URL(url);
  if (parsed.origin !== origin || !parsed.pathname.startsWith('/api/openmaic/interactive-runtime/')) return;
  const [runtime, version, ...parts] = parsed.pathname.slice('/api/openmaic/interactive-runtime/'.length).split('/');
  const root = runtimeRoots.get(runtime);
  if (!root || version !== (runtime === 'three' ? '0.160.0' : INTERACTIVE_RUNTIME_VERSIONS[runtime])
    || !parts.length || parts.some(part => !/^[\w@+,-][\w@+.,-]*$/u.test(part))) return;
  const asset = parts.join('/');
  if (!/\.(?:m?js|css|wasm|data|woff2?|ttf|zip|json)$/u.test(asset)) return;
  if (runtime === 'three' && !/^(?:build\/three(?:\.module)?(?:\.min)?|examples\/jsm\/.+)\.js$/u.test(asset)) return;
  return path.join(process.cwd(), 'node_modules', root, ...parts);
}

export type InteractiveAudit = { status: 'checked' | 'unavailable'; errors: string[]; ready: boolean;
  actions: number; operated: boolean; reset: boolean; reason?: string; diagnostics?: string[];
  observedChange?: boolean; staleGraphic?: true; graphicChanged?: true;
  resetMismatch?: true; syncReplay?: 'restored' | 'missing' | 'mismatch';
  mountedVerified?: true; bindingMismatch?: true; scriptPatchEligible?: false; agencyConcern?: AgencyConcern };

function message(action: Action) {
  switch (action.type) {
    case 'widget_setState': return { type: 'SET_WIDGET_STATE', state: action.state, content: action.content };
    case 'widget_highlight': return { type: 'HIGHLIGHT_ELEMENT', target: action.target, content: action.content };
    case 'widget_annotation': return { type: 'ANNOTATE_ELEMENT', target: action.target, content: action.content };
    case 'widget_reveal': return { type: 'REVEAL_ELEMENT', target: action.target, content: action.content };
  }
}

// A select's value need not be numeric. Pick by index, without copying any
// authored values into the server log. Never submit or fill in an answer.
const safeControl = ':enabled:visible:not([data-activity-complete],[data-activity-reset],[form],'
  + '[aria-disabled=true],[data-check],[data-answer],[data-response],[data-run],[data-execute],'
  + ':is(form,[inert],[hidden],[aria-disabled=true],[data-question],[data-quiz],[data-assessment],'
  + '[data-response],[data-answer],[role=radiogroup]) *)';

async function operate(frame: Frame): Promise<boolean> {
  const controls = frame.locator('select:not([multiple]), input[type=range], input[type=checkbox], '
    + 'button[type=button]:is([aria-pressed=false],[aria-label="放大"],[aria-label="Zoom in" i])')
    .and(frame.locator(safeControl));
  const operation = await controls.evaluateAll(nodes => {
    for (const [index, node] of nodes.slice(0, 64).entries()) {
      if (node instanceof HTMLSelectElement) {
        const option = Array.from(node.options).findIndex(o => o.value && o.value !== node.value
          && !o.matches(':disabled') && !o.closest('[hidden]') && getComputedStyle(o).display !== 'none');
        if (option >= 0) return { index, option };
      } else if (node instanceof HTMLInputElement) {
        if (node.type === 'checkbox') return { index, key: 'Space' };
        const min = Number(node.min || '0'), max = Number(node.max || '100');
        if (max > min) return { index, key: node.valueAsNumber >= max ? 'ArrowLeft' : 'ArrowRight' };
      }
    }
    const index = nodes.findIndex(node => node instanceof HTMLButtonElement);
    if (index >= 0) return { index, key: 'Enter' };
  });
  if (!operation) return false;
  const control = controls.nth(operation.index);
  if (operation.option !== undefined) await control.selectOption({ index: operation.option }, { timeout: 600 });
  else if (operation.key) await control.press(operation.key, { timeout: 600 });
  else return false;
  return true;
}

// A selector can change the starting conditions without actually taking a
// step. Only advance a clearly labelled exploration, never a run/submit action.
const forward = /^(?:下一(?:步|段|阶段|帧)|(?:追踪|展开|显示|观察|前进)下一(?:步|段|阶段|帧)\p{Script=Han}{0,6}|next (?:step|segment|stage|frame))$/iu;
async function advance(frame: Frame, firstStep?: () => Promise<void>) {
  const next = frame.getByRole('button', { name: forward }).and(frame.locator('button[type=button]' + safeControl));
  let advanced = false;
  for (let i = 0; i < 2 && await next.count() === 1; i++) {
    await next.press('Enter', { timeout: 450 });
    advanced = true;
    await frame.page().waitForTimeout(60);
    if (!i) await firstStep?.();
  }
  return advanced;
}

// Run in the sandbox. Inspect explicitly labelled crossings only. Hit-test
// painted strokes in screen coordinates so viewBox, zoom and nested transforms
// cannot turn a coincident point into a mismatch. This is a review signal,
// never evidence for changing an equation or snapping a learner's drawing.
function crossingNeedsReview() {
  const visible = (e: SVGElement) => !e.closest('defs,marker,clipPath,mask,symbol,pattern')
    && e.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  const named = (e: Element) => /(?:交点|交会点|交汇点)$|\bintersection(?: point)?\b/i.test(
    (e.getAttribute('aria-label') || e.querySelector(':scope > title')?.textContent || '').trim());
  for (const svg of Array.from(document.querySelectorAll('svg')).slice(0, 12)) {
    if (!visible(svg) || svg.getBoundingClientRect().width < 120) continue;
    const marks = Array.from(svg.querySelectorAll('circle')).slice(0, 96).filter(e => {
      const group = e.parentElement;
      return (named(e) || group?.tagName === 'g' && named(group)) && visible(e)
        && e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().width <= 24;
    });
    if (!marks.length) continue;
    const strokes = Array.from(svg.querySelectorAll<SVGGeometryElement>('line,polyline,path')).slice(0, 96)
      .filter(e => {
        if (!visible(e) || /[zZ]/.test(e.getAttribute('d') ?? '')) return false;
        const style = getComputedStyle(e), box = e.getBoundingClientRect();
        return style.stroke !== 'none' && Number(style.strokeOpacity) > 0 && style.strokeDasharray === 'none'
          && parseFloat(style.strokeWidth) > 0 && Math.hypot(box.width, box.height) >= 48;
      });
    if (strokes.length < 2) continue;
    for (const mark of marks.slice(0, 8)) {
      const rect = mark.getBoundingClientRect(), x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
      let hits = 0;
      for (const stroke of strokes) {
        const inverse = stroke.getScreenCTM()?.inverse();
        if (!inverse) continue;
        const touches = [[0, 0], [2, 0], [-2, 0], [0, 2], [0, -2]].some(([dx, dy]) =>
          stroke.isPointInStroke(new DOMPoint(x + dx, y + dy).matrixTransform(inverse)));
        if (touches && ++hits >= 2) break;
      }
      if (hits < 2) return true;
    }
  }
  return false;
}

// Runs inside the sandbox. Keep the baseline in a JSHandle and return only
// evidence flags. Text from a lesson or an entered value must not be logged.
function createObserver() {
  const view = {
    read() {
      const visibility = { checkOpacity: true, checkVisibilityCSS: true };
      const svgs = Array.from(document.querySelectorAll('svg')).filter(svg => svg.checkVisibility(visibility)).slice(0, 16);
      const graphic = svgs.map(svg => svg.outerHTML.slice(0, 32_768)).join('\n');
      const labels: string[] = [], readings: string[] = [], text: string[] = [];
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let i = 0; i < 2048 && walker.nextNode(); i++) {
        const el = walker.currentNode.parentElement;
        const value = walker.currentNode.textContent?.trim().slice(0, 512);
        if (!value || !el || el.closest('button, select, textarea, script, style, template')
          || !el.checkVisibility(visibility)) continue;
        text.push(value);
        const numbers = value.match(/[+−-]?\d+(?:[.,]\d+)?/gu);
        if (!numbers) continue;
        if (el.closest('svg text')) labels.push(...numbers);
        else if (!el.closest('svg')) readings.push(...numbers);
      }
      const bindings = document.querySelectorAll('span[data-maic-bind], tspan[data-maic-bind]');
      let mismatch = false;
      if (bindings.length) {
        const sources = new Map<string, Element | null>();
        for (const node of document.querySelectorAll('[id]')) sources.set(node.id, sources.has(node.id) ? null : node);
        for (const target of bindings) {
          const source = sources.get(target.getAttribute('data-maic-bind')!);
          if (!source || source.childElementCount || target.childElementCount || source.hasAttribute('data-maic-bind')
            || !source.matches('output,span,tspan,text,strong,b,em,dd,td')
            || !source.checkVisibility(visibility) || !target.checkVisibility(visibility)) continue;
          if (target.textContent !== source.textContent) { mismatch = true; break; }
        }
      }
      const controls = Array.from(document.querySelectorAll<HTMLInputElement | HTMLSelectElement>(
        'input[type=range], input[type=checkbox], select:not([multiple])',
      )).slice(0, 64).map(node => node instanceof HTMLInputElement && node.type === 'checkbox' ? node.checked : node.value);
      return { graphic, labels: labels.join('|'), readings: readings.join('|'), mismatch, text: text.join('\n'),
        controls: JSON.stringify(controls),
        pressed: Array.from(document.querySelectorAll('button[aria-pressed]'), el => el.getAttribute('aria-pressed')).join('|'),
        bitmap: Array.from(document.querySelectorAll('canvas, video')).some(el => el.checkVisibility(visibility)) };
    },
  };
  const before = view.read();
  let operated = before;
  return (afterReset: boolean) => {
    const after = view.read();
    const readoutChanged = !!before.readings && !!after.readings && before.readings !== after.readings;
    const labelsVisible = !!before.labels && !!after.labels;
    if (!afterReset) operated = after;
    // A reset notice, explanation or comparison history may legitimately
    // differ from the opening text. Compare only controls and diagram values.
    const resetStuck = afterReset && operated.controls !== before.controls && after.controls === operated.controls;
    return { changed: before.graphic !== after.graphic || before.text !== after.text || before.pressed !== after.pressed,
      staleGraphic: readoutChanged && labelsVisible && before.labels === after.labels && before.graphic === after.graphic,
      graphicChanged: labelsVisible && before.labels !== after.labels,
      bitmap: before.bitmap || after.bitmap, mismatch: after.mismatch, resetStuck };
  };
}

type AuditWindow = Window & {
  audit: { ready: boolean; reset: boolean; errors: string[]; unavailable: boolean; initialViewFailure: boolean;
    probeFailure: boolean };
  probe: (phase: 'start' | 'advance' | 'freeze' | 'replay') => boolean;
};

// Keyboard activation can work even when the SVG has no pointer target.
// Keep this advisory: another input path may control the same object.
function hasEmptySvgButton(): boolean {
  for (const el of Array.from(document.querySelectorAll('svg [role="button"][tabindex]')).slice(0, 160)) {
    if (!(el instanceof SVGPathElement || el instanceof SVGGElement) || el.tabIndex < 0
      || el.closest('defs,clipPath,marker,mask,pattern,symbol,[hidden],[inert],[disabled],[aria-hidden="true"],[aria-disabled="true"]')
      // Chromium can report checkVisibility=true inside display:none SVG groups.
      || !el.getClientRects().length || !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
    const css = getComputedStyle(el);
    if (css.pointerEvents === 'none' || el.querySelector('*:not(title,desc,metadata)')) continue;
    const box = el.getBoundingClientRect();
    // Single-axis strokes and zero-length round caps can have useful hit areas.
    // Check the computed path, including CSS d:path(...), not just the attribute.
    if (!box.width && !box.height && (el instanceof SVGGElement || css.getPropertyValue('d') === 'none')) return true;
  }
  return false;
}

// Match the same mounted diagrams across widths. Responsive text alternatives
// can be intentional, so these observations only request teacher review.
function diagramLabels() {
  const diagrams = Array.from(document.querySelectorAll('svg')).slice(0, 16);
  // Keep the serialized frame callback independent of transpiler name helpers.
  const labels = { measure() {
    return diagrams.map(svg => {
      const bounds = svg.getBoundingClientRect();
      if (!svg.isConnected || bounds.width < 120 || bounds.height < 70 || !svg.checkVisibility()) return;
      const boxes = Array.from(svg.querySelectorAll('text')).slice(0, 80)
        .filter(t => t.textContent?.trim() && t.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))
        .map(t => t.getBoundingClientRect()).filter(r => r.width > 0 && r.height > 0);
      const overlap = boxes.some((a, i) => boxes.slice(i + 1).some(b => {
        const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        return w > 0 && h > 0 && w * h > 0.28 * Math.min(a.width * a.height, b.width * b.height);
      }));
      // An off-screen label in a scrollable panel is still reachable. Flag
      // only complete horizontal clipping by a non-scrolling ancestor.
      let clipped = false;
      for (let outer = svg.parentElement; outer && !clipped; outer = outer.parentElement) {
        if (outer.scrollWidth <= outer.clientWidth) continue;
        const overflow = getComputedStyle(outer).overflowX;
        if (overflow === 'auto' || overflow === 'scroll') break;
        if (overflow !== 'hidden' && overflow !== 'clip') continue;
        const edge = outer.getBoundingClientRect();
        clipped = boxes.some(box => box.right <= edge.left || box.left >= edge.right);
      }
      return { count: boxes.length, overlap, clipped };
    });
  } };
  const wide = labels.measure();
  return (narrow: boolean) => {
    const current = narrow ? labels.measure() : wide;
    return {
      hasLabels: current.some(item => item && item.count >= 3),
      clipped: current.some(item => item?.clipped),
      arrowCorrected: !!document.querySelector('svg marker[data-maic-arrow-correction]'),
      arrowReview: !!document.querySelector('svg marker[data-maic-arrow-review]'),
      overlap: current.some(item => item?.overlap),
      hidden: current.some((item, i) => item?.count === 0 && (wide[i]?.count ?? 0) >= 3),
    };
  };
}

async function inspect(browser: Browser, content: GeneratedInteractiveContent, actions: Action[], reviewAgency: boolean,
  expiresAt: number, subjectExperience: boolean, mountedTargets?: string[]): Promise<InteractiveAudit> {
  const context = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: false, offline: true,
    viewport: { width: 1200, height: 740 } });
  const errors = new Set<string>();
  let missingRuntime = false;
  let served = false;
  await context.routeWebSocket('**/*', socket => socket.close());
  await context.route('**/*', async (route: Route) => {
    const url = route.request().url();
    if (!served && url === origin + '/') {
      served = true;
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body></body></html>',
        headers: { 'Content-Security-Policy': "default-src 'none'; frame-src 'self' about:; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; worker-src blob:; connect-src 'self'; base-uri 'none'; form-action 'none'" } });
    }
    const file = localInteractiveAsset(url);
    if (file && route.request().method() === 'GET') {
      try { return await route.fulfill({ path: file, headers: { 'access-control-allow-origin': '*' } }); }
      catch { missingRuntime = true; }
    }
    if (['script', 'fetch', 'xhr'].includes(route.request().resourceType())) missingRuntime = true;
    await route.abort().catch(() => {});
  });
  const page = await context.newPage();
  await page.goto(origin);
  const html = patchHtmlForIframe(content.html, content);
  const messages = actions.map(message).filter(value => value !== undefined);
  await page.evaluate(async source => {
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.width = '1160'; frame.height = '710';
    const log = { ready: false, reset: false, errors: [] as string[], unavailable: false, initialViewFailure: false,
      probeFailure: false };
    // Keep the opaque broadcast in the isolated parent. Never serialize the
    // lesson payload, user-entered values or a synthetic snapshot to Node.
    let collecting = false, probing = false, snapshot: object | null = null;
    Object.assign(window, { audit: log, probe(phase: Parameters<AuditWindow['probe']>[0]) {
      collecting = phase === 'start' || phase === 'advance';
      probing = phase === 'advance' || phase === 'replay';
      if (phase === 'replay' && snapshot) {
        frame.contentWindow!.postMessage({ __maicInteractive: true, kind: 'apply-state', state: snapshot }, '*');
      }
      return !!snapshot;
    } });
    window.addEventListener('message', event => {
      const data = event.data;
      if (event.source !== frame.contentWindow || !data?.__maicInteractive) return;
      if (data.kind === 'activity-ready') log.ready = true;
      if (data.kind === 'activity-reset') log.reset = true;
      if (collecting && data.kind === 'state-broadcast') {
        const state = data.state;
        snapshot = state && typeof state === 'object' && !Array.isArray(state) && Object.keys(state).length ? state : null;
      }
      if (data.kind === 'runtime-error' && typeof data.message === 'string') {
        if (probing) { log.probeFailure = true; return; }
        if (data.errorKind === 'resource') log.unavailable = true;
        if (data.errorKind === 'initial-view') log.initialViewFailure = true;
        if (!['error', 'unhandledrejection', 'initial-view'].includes(data.errorKind)) return;
        const text = data.message.slice(0, 180);
        if (log.errors.length < 4 && !log.errors.includes(text)) log.errors.push(text);
      }
    });
    await new Promise<void>(resolve => {
      frame.onload = () => resolve();
      frame.srcdoc = source; document.body.appendChild(frame);
    });
  }, html);
  const frame = page.frames().find(f => f.parentFrame() === page.mainFrame());
  // A sandboxed cross-origin frame can throttle animation frames before the
  // first paint. Exercise the same resize hook as the actual lesson player.
  if (content.activityLifecycle === 'player-managed-v1') await frame?.evaluate(() => window.dispatchEvent(new Event('resize')));
  const observe = () => page.evaluate(() => (window as unknown as AuditWindow).audit);
  const probe = (phase: Parameters<AuditWindow['probe']>[0]) =>
    page.evaluate(value => (window as unknown as AuditWindow).probe(value), phase);
  await page.waitForTimeout(75);
  let initial = await observe();
  for (let cycle = 0; cycle < 15 && !initial.ready && !initial.errors.length && !initial.unavailable; cycle++) {
    await page.waitForTimeout(75);
    initial = await observe();
  }
  if (initial.ready && !initial.errors.length) {
    await page.evaluate(events => {
      const target = document.querySelector('iframe')!.contentWindow!;
      for (const event of events) target.postMessage(event, '*');
    }, messages);
  }
  let operated = false, reset = false;
  const evidence: Partial<InteractiveAudit> = {};
  const diagnostics: string[] = [];
  let agency: AgencyConcern | 'confirm' | undefined;
  let confirm: (() => Promise<AgencyConcern | undefined>) | undefined;
  if (frame && initial.ready && !initial.errors.length) {
    if (mountedTargets) {
      // Inspect the lesson in the existing isolated player. A string in the
      // generated script, a hidden button or a detached node is no evidence.
      const issues = await frame.evaluate((ids: string[]) => {
        const failures: string[] = [];
        for (const name of ['reset', 'complete']) {
          const controls = document.querySelectorAll('[data-activity-' + name + ']');
          const el = controls[0];
          if (controls.length !== 1 || !(el instanceof HTMLButtonElement)
            || el.getAttribute('type')?.toLowerCase() !== 'button'
            || el.matches(':disabled,[data-activity-reset][data-activity-complete]')
            || el.closest('[hidden],[inert]') || !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
            || !el.offsetWidth || !el.offsetHeight) failures.push('Invalid mounted activity control: ' + name);
        }
        const seen = new Map<string, number>();
        for (const el of document.querySelectorAll('[id]')) seen.set(el.id, (seen.get(el.id) ?? 0) + 1);
        for (const id of ids) if (seen.get(id) !== 1) failures.push('Missing or ambiguous mounted teaching target: ' + id);
        return failures;
      }, mountedTargets);
      for (const issue of issues) errors.add(issue);
      if (!issues.length) evidence.mountedVerified = true;
    }
    // Code editors and skills must never be executed to collect sync evidence.
    const canOperate = content.widgetType !== 'code' && content.widgetType !== 'procedural-skill';
    const stateObserver = canOperate ? await frame.evaluateHandle(createStateObserver) : undefined;
    const stable = async (phase: 'before' | 'operated' | 'reset' | 'replay') => {
      if (!stateObserver) return;
      if (phase !== 'before') await stateObserver.evaluate(read => read('sample'));
      await page.waitForTimeout(65);
      return stateObserver.evaluate((read, key) => read(key), phase);
    };
    const baseline = await stable('before');
    if (canOperate && subjectExperience && await frame.evaluate(hasEmptySvgButton)) {
      diagnostics.push('图中有可聚焦的按钮缺少点击区域，请用鼠标或触屏核对能否直接操作。');
    }
    const checkCrossing = () => frame.evaluate(crossingNeedsReview).catch(() => false);
    const inspectCrossings = subjectExperience && canOperate && /交点|交会点|交汇点|intersection/i.test(content.html);
    const displaced = inspectCrossings && await checkCrossing();
    const sample = await frame.evaluateHandle(createObserver);
    // Inspect the actual mounted surface before and after the existing safe
    // operation. Avoid guessing about direct manipulation on custom surfaces.
    const study = reviewAgency && canOperate && content.executionPolicy === 'learner-paced-v1'
      && !/(?:\bon|['"`])(?:pointermove|mousemove|touchmove|dragstart|dragover|drop)\b|\bsetPointerCapture\s*\(/iu.test(content.html)
      && !/\.(?:client[XY]|offset[XY]|movement[XY]|touches)\b/u.test(content.html)
      ? await frame.evaluateHandle(createAgencyObserver, { safe: safeControl.replace(':visible', ''), advance: forward.source, subjectExperience })
        .catch(() => undefined) : undefined;
    if (canOperate) {
      await probe('start');
      operated = await operate(frame);
    }
    const observeView = async (afterReset: boolean) => {
      await page.waitForTimeout(90);
      let state = await sample.evaluate((read, reset) => read(reset), afterReset);
      if (state.mismatch || state.resetStuck || !afterReset && operated && (!state.changed || state.staleGraphic)) {
        await page.waitForTimeout(220);
        state = await sample.evaluate((read, reset) => read(reset), afterReset);
      }
      if (state.mismatch) evidence.bindingMismatch = true;
      return state;
    };
    let state = await observeView(false);
    let advanced = false;
    if (canOperate && content.executionPolicy === 'learner-paced-v1' && !(await observe()).errors.length) {
      await probe('advance');
      // Consecutive steps can highlight a layer and then restore the full view.
      const sampleStep = study && subjectExperience
        ? () => study.evaluate(read => read.sampleStep()).catch(() => undefined) : undefined;
      if (await advance(frame, sampleStep)) {
        advanced = true;
        operated = true;
        // Allow the throttled-frame broadcast fallback to publish the last step.
        await page.waitForTimeout(90);
        state = await sample.evaluate(read => read(false));
      }
    }
    const changed = operated ? await stable('operated') : undefined;
    const captured = await probe('freeze');
    if (displaced || (inspectCrossings && operated && await checkCrossing())) {
      diagnostics.push('图中标明的交点可能偏离线条，请对照初始和操作后的画面核对交点位置与绘制路径。');
    }
    if (study) {
      const finding = await study.evaluate((read, flags) => read.observed(flags), { operated, advanced }).catch(() => undefined);
      if (finding === 'figure') {
        // The last step may restore the original markup, or a CSS change
        // outside the SVG may have altered its visible layers.
        state.changed = true;
        state.staleGraphic = false;
      } else agency = finding;
      if (agency === 'confirm') confirm = () => study.evaluate(read => read.confirm());
    }
    if (operated) {
      if (state.graphicChanged) evidence.graphicChanged = true;
      if (state.changed || !state.bitmap) evidence.observedChange = state.changed;
      if (state.staleGraphic && !state.bitmap) {
        evidence.staleGraphic = true;
        diagnostics.push('操作后页面读数已变化，图中数字标签未变化，请核对是否应同步。');
      } else if (evidence.observedChange === false) {
        diagnostics.push('操作后未观察到文字或矢量图变化，请核对反馈是否符合教学目标。');
      }
    }
    const button = frame.locator('button[data-activity-reset]:enabled:visible');
    if (await button.count() === 1) {
      await button.press('Enter', { timeout: 800 }); reset = true;
      const restored = await observeView(true);
      let cleared = operated ? await stable('reset') : undefined;
      if (cleared?.residue && !restored.resetStuck) {
        await page.waitForTimeout(160);
        cleared = await stable('reset');
      }
      if (operated && (cleared?.residue || restored.resetStuck) && !restored.bitmap && !messages.some(m => m.type === 'SET_WIDGET_STATE')) {
        evidence.resetMismatch = true;
        diagnostics.push('重置后仍有控件、读数或图形保留操作后的状态，请核对是否回到初始画面。');
      }
      if (changed?.changed && (baseline?.declared || changed.declared || captured) && (await observe()).reset) {
        if (!captured) {
          evidence.syncReplay = 'missing';
          diagnostics.push('操作后未收到有效的同步状态，请核对画面变化是否已广播。');
        } else if (cleared?.comparable) {
          await probe('replay');
          await page.waitForTimeout(90);
          let replay = await stable('replay');
          if (replay?.mismatch) {
            await page.waitForTimeout(160);
            replay = await stable('replay');
          }
          if (replay?.comparable) {
            if (replay.mismatch || (await observe()).probeFailure) {
              evidence.syncReplay = 'mismatch';
              diagnostics.push('重置后回放实际广播，未完整恢复操作时的控件、读数或图形，请核对同步范围。');
            } else if (!cleared.residue) evidence.syncReplay = 'restored';
          }
        }
      }
    }
    if (canOperate && content.executionPolicy === 'learner-paced-v1' && !(await observe()).errors.length) {
      const labels = await frame.evaluateHandle(diagramLabels);
      const wide = await labels.evaluate(read => read(false));
      if (wide.arrowCorrected) diagnostics.push('已对照图中的方向说明校正箭头朝向，请核对图例与路径。');
      if (wide.arrowReview) diagnostics.push('图中箭头与绘制路径可能反向，请核对实际指向。');
      if (wide.clipped) diagnostics.push('投影时有图中文字被容器横向裁掉，请核对完整画面。');
      if (wide.overlap) diagnostics.push('投影尺寸下图中有文字范围重叠，请核对标注是否清楚。');
      if (wide.hasLabels) {
        await probe('freeze');
        await page.locator('iframe').evaluate(el => { el.setAttribute('width', '390'); el.setAttribute('height', '844'); });
        // A nested viewport can update CSS media queries before delivering
        // its resize notification, especially in a background browser tab.
        await frame.evaluate(() => {
          if (innerWidth <= 390) window.dispatchEvent(new Event('resize'));
        });
        await page.waitForTimeout(85);
        const narrow = await labels.evaluate(read => read(true));
        if (narrow.clipped) diagnostics.push('窄屏下有图中文字被容器横向裁掉，请核对操作对象是否可见。');
        if (narrow.hidden) diagnostics.push('窄屏下图中标注全部隐藏，请核对是否有可读的对应说明、是否提前展示结论。');
        if (narrow.overlap) diagnostics.push('窄屏下图中有文字范围重叠，请核对标注是否清楚。');
      }
    }
  } else await page.waitForTimeout(75);
  const result = await observe();
  if (result.probeFailure && !evidence.syncReplay) diagnostics.push('分步探索或同步回放时遇到异常，请在预览中核对。');
  for (const error of result.errors) errors.add(error);
  if (evidence.bindingMismatch) errors.add('Observable binding mismatch');
  if (result.initialViewFailure || evidence.bindingMismatch) evidence.scriptPatchEligible = false;
  const unavailable = missingRuntime || result.unavailable || !result.ready && !errors.size
    || [...errors].some(error => /WebGL context|Error creating WebGL|Failed to fetch|Failed to load module|^Script error\./iu.test(error));
  if (agency && !unavailable && !errors.size) {
    // A second, optional press must never affect the captured runtime verdict,
    // sync check, script repair decisions or availability under a tight budget.
    if (agency === 'confirm' && confirm && expiresAt - Date.now() > 300) {
      const confirmed = await Promise.race([confirm().catch(() => undefined), page.waitForTimeout(150).then(() => undefined)]);
      if (confirmed) agency = confirmed;
    }
    if (agency !== 'confirm') evidence.agencyConcern = agency;
  }
  return { status: unavailable ? 'unavailable' : 'checked', errors: [...errors], ready: result.ready, ...evidence,
    ...(diagnostics.length ? { diagnostics } : {}),
    actions: initial.ready && !initial.errors.length ? messages.length : 0, operated, reset: reset && result.reset,
    ...(unavailable ? { reason: '未能确认本地运行库、图形环境或页面就绪状态' } : {}) };
}

export async function auditInteractiveBrowser(content: GeneratedInteractiveContent, actions: Action[], signal?: AbortSignal,
  learnerAgency = false, subjectExperience = false, mountedTargets?: string[]): Promise<InteractiveAudit> {
  signal?.throwIfAborted();
  return withGenerationResource('browser', () => measureGenerationPhase('browser', async () => {
    let browser: Browser | undefined;
    let timer: NodeJS.Timeout | undefined;
    let cancel: (() => void) | undefined;
    const started = Date.now();
    try {
      browser = await chromium.launch({ headless: true, chromiumSandbox: true, timeout: 5000,
        executablePath: process.env.OPENPBL_CHROMIUM_EXECUTABLE_PATH?.trim() || undefined,
        args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND',
          '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'] });
      signal?.throwIfAborted();
      const deadline = new Promise<never>((_, reject) => {
        cancel = () => reject(new Error('浏览器执行检查已中止'));
        signal?.addEventListener('abort', cancel, { once: true });
        timer = setTimeout(() => reject(new Error('浏览器执行检查超时')), Math.max(1, 5000 - (Date.now() - started)));
      });
      return await Promise.race([inspect(browser, content, actions, learnerAgency || subjectExperience, started + 5000, subjectExperience, mountedTargets), deadline]);
    } catch (error) {
      signal?.throwIfAborted();
      return { status: 'unavailable' as const, errors: [], ready: false, actions: 0, operated: false, reset: false,
        reason: error instanceof Error ? error.message.split('\n')[0].slice(0, 180) : '浏览器不可用' };
    } finally {
      clearTimeout(timer);
      if (cancel) signal?.removeEventListener('abort', cancel);
      await browser?.close().catch(() => {});
    }
  }), { signal });
}
