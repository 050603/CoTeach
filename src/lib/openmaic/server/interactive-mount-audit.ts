import path from 'node:path';
import { chromium, type Browser, type Frame, type Route } from 'playwright-core';
import { INTERACTIVE_LIBRARIES } from '@openmaic/generation';
import { INTERACTIVE_RUNTIME_VERSIONS } from '@/lib/browser/runtime-asset-versions';
import { measureGenerationPhase } from '@/lib/course-generation/performance';
import { withGenerationResource } from '@/lib/course-generation/scheduling-controller';
import { patchHtmlForIframe } from '../utils/iframe';
import { exerciseNumericControl, inspectRenderedInteraction, interactionCandidates, sampleInteraction } from './interactive-render-check';
import type { GeneratedInteractiveContent } from '../types/generation';
import type { InteractiveRuntimeAudit } from '../generation/course-quality';
import { findInteractiveRuntimeContractIssues, type VerifiedInteractiveMount, type VerifyInteractiveMount } from '../generation/interactive-quality';
const origin = 'https://interactive-check.invalid';
const runtimeRoots = new Map([['three', 'three'], ['codemirror', 'codemirror'], ['katex', 'katex/dist'],
  ['pyodide', 'pyodide'], ['monaco', 'monaco-editor/min/vs']]);

// No server requests, credentials, app routes, CDN fallbacks or optional wheel
// downloads. The only readable paths are versioned public runtime assets.
export function localInteractiveAsset(url: string) {
  const parsed = new URL(url);
  if (parsed.origin !== origin || parsed.username || parsed.password) return;
  if (parsed.pathname.startsWith('/vendor/interactive/')) {
    const relative = parsed.pathname.slice('/vendor/interactive/'.length);
    if (relative.split('/').some(part => !/^[\w@+,-][\w@+.,-]*$/u.test(part))
      || !/\.(?:m?js|css|wasm|woff2?|ttf|json)$/u.test(relative)) return;
    for (const lib of INTERACTIVE_LIBRARIES) {
      const dir = lib.package + '@' + lib.version + '/';
      if (!relative.startsWith(dir)) continue;
      const asset = relative.slice(dir.length);
      if (lib.files.some(file => asset === file || !path.extname(file) && asset.startsWith(file + '/'))) {
        return path.join(process.cwd(), 'public/vendor/interactive', relative);
      }
    }
    return;
  }
  if (!parsed.pathname.startsWith('/api/openmaic/interactive-runtime/')) return;
  const [runtime, version, ...parts] = parsed.pathname.slice('/api/openmaic/interactive-runtime/'.length).split('/');
  const root = runtimeRoots.get(runtime);
  if (!root || version !== (runtime === 'three' ? '0.160.0' : INTERACTIVE_RUNTIME_VERSIONS[runtime])
    || !parts.length || parts.some(part => !/^[\w@+,-][\w@+.,-]*$/u.test(part))) return;
  const asset = parts.join('/');
  if (!/\.(?:m?js|css|wasm|data|woff2?|ttf|zip|json)$/u.test(asset)) return;
  if (runtime === 'three' && !/^(?:build\/three(?:\.module)?(?:\.min)?|examples\/jsm\/.+)\.js$/u.test(asset)) return;
  return path.join(process.cwd(), 'node_modules', root, ...parts);
}

// Only a response that was stable *before* the action counts as evidence.
// A ticking clock, changing animation or control thumb must not pass the probe.
async function exerciseNativeControls(frame: Frame, observe: (phase: string) => Promise<void>,
  failed: () => Promise<boolean>) {
  const probes: InteractiveRuntimeAudit['probes'] = [];
  const controls = frame.locator('input[type=range],input[type=number],input[type=checkbox],select,button');
  const candidates = await controls.evaluateAll(interactionCandidates);
  for (const { index, control, key } of candidates) {
    const target = controls.nth(index);
    const initial = await frame.evaluate(sampleInteraction);
    await frame.page().waitForTimeout(80);
    const before = await frame.evaluate(sampleInteraction);
    try {
      // The first input may rebuild the entire control bar. Never send a
      // stale action to a different node or to a form.
      const kind = await target.evaluate(el => {
        if (!(el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLButtonElement)
          || el.form || el.closest('a,form,[form],[hidden],[inert],[aria-disabled=true]')) return;
        return el instanceof HTMLInputElement ? el.type : el.localName;
      }, undefined, { timeout: 280 });
      if (kind !== control) continue;
      if (control === 'button' || control === 'checkbox') await target.click({ timeout: 450 });
      else await target.press(key, { timeout: 450 });
    } catch {
      if (await failed()) break;
      continue;
    }
    await frame.page().waitForTimeout(120);
    await observe('调整控件后');
    const after = await frame.evaluate(sampleInteraction);
    const changed = (['graphic', 'readout', 'observation'] as const)
      .filter(k => initial[k] === before[k] && before[k] !== after[k]);
    probes.push({ control, changed });
    if (await failed()) break;
  }
  return probes;
}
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

async function inspect(browser: Browser, content: GeneratedInteractiveContent, targetIds: string[]) {
  const native = content.activityLifecycle === 'openmaic-native-v1';
  const context = await browser.newContext({ acceptDownloads: false, offline: true,
    viewport: { width: 1200, height: 740 } });
  // Playwright's built-in serviceWorkers:'block' script reads
  // navigator.serviceWorker even inside an opaque sandbox. Chrome can deliver
  // its SecurityError to the authored page's own startup-error listener. Block
  // registration in accessible origins and leave Chromium's stronger opaque
  // origin restriction intact. worker-src excludes HTTP(S) scripts as well.
  await context.addInitScript(() => {
    if (window.origin === 'null') return;
    const workers = navigator.serviceWorker;
    if (workers) Object.defineProperty(workers, 'register', {
      value: () => Promise.reject(new DOMException('Registration denied', 'SecurityError')),
    });
  });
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
  // As in OpenMAIC's render-service interactive runtime, observe both the
  // initial load and actions. Only retain the phase, never arbitrary page data.
  let exception = false;
  page.on('pageerror', error => {
    if (!/^ResizeObserver loop (?:completed with undelivered notifications|limit exceeded)[.]?$/.test(error.message)) exception = true;
  });
  await page.goto(origin);
  await page.evaluate(async html => {
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.width = '1160';
    frame.height = '710';
    const log = { ready: false, failed: false };
    Object.assign(window, { audit: log });
    window.addEventListener('message', ({ source, data }) => {
      if (source !== frame.contentWindow || !data?.__maicInteractive) return;
      if (data.kind === 'activity-ready') log.ready = true;
      if (data.kind === 'runtime-error' && ['error', 'unhandledrejection', 'initial-view'].includes(data.errorKind)) log.failed = true;
    });
    await new Promise<void>(resolve => {
      frame.onload = () => resolve();
      frame.srcdoc = html;
      document.body.appendChild(frame);
    });
  }, patchHtmlForIframe(content.html, native ? { ...content, documentRevision: 'audit' } : content));
  const frame = page.frames().find(f => f.parentFrame() === page.mainFrame());
  if (!frame) throw Error('无法加载互动页面');
  // Hidden tabs can delay requestAnimationFrame. Use the same readiness
  // event as the real player, without scrolling, clicking or editing HTML.
  await frame.evaluate(() => window.dispatchEvent(new Event('resize')));
  type Host = Window & { audit: { ready: boolean; failed: boolean } };
  await page.waitForFunction(() => {
    const log = (window as unknown as Host).audit;
    return log.ready || log.failed;
  // A cold GPU process may take several seconds to deliver the first frame.
  // Still return immediately on ready or a real startup error.
  }, undefined, { timeout: native ? 8000 : 1400, polling: 40 });
  // The initial view can be ready before a second render creates stage
  // targets or navigation. Wait only on incomplete markup, and never infer
  // a binding from a string, detached element, or duplicate DOM id.
  const issues = await frame.evaluate(({ ids, managed }) => {
    const inspectBindings = () => {
      const failures: string[] = [];
      for (const name of managed ? ['reset', 'complete'] : []) {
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
    };
    const initial = inspectBindings();
    if (!initial.length) return initial;
    return new Promise<string[]>(resolve => {
      let pending = 0;
      const finish = (result: string[]) => {
        observer.disconnect();
        clearTimeout(deadline);
        cancelAnimationFrame(pending);
        resolve(result);
      };
      const observer = new MutationObserver(() => {
        if (!pending) pending = requestAnimationFrame(() => {
          pending = 0;
          const current = inspectBindings();
          if (!current.length) finish(current);
        });
      });
      const deadline = setTimeout(() => finish(inspectBindings()), 500);
      observer.observe(document, { childList: true, attributes: true, subtree: true });
    });
  }, { ids: targetIds, managed: content.activityLifecycle === 'player-managed-v1' });
  const emptyButton = await frame.evaluate(hasEmptySvgButton);
  const status = await page.evaluate(() => (window as unknown as Host).audit);
  const notes = new Set<string>();
  const failed = async () => exception || await page.evaluate(() => (window as unknown as Host).audit.failed);
  let probes: InteractiveRuntimeAudit['probes'] = [];
  if (status.failed || exception) notes.add('互动页初始化出现运行错误，请检查初始画面和控件。');
  if (!issues.length && status.ready && !status.failed && !exception) {
    await frame.evaluate(() => document.fonts.ready.then(() => undefined));
    const observe = async (phase: string) => {
      const view = await frame.evaluate(inspectRenderedInteraction);
      if (view.invalidGeometry || view.invalidReadouts) {
        notes.add(`互动页${phase}存在无效数值，涉及 ${view.invalidGeometry} 个图形和 ${view.invalidReadouts} 处读数，请核对计算与图形绑定。`);
      }
      if (view.outsidePanel) notes.add('互动图中文字可能超出所在区域，请核对文字与边框。');
      if (view.overlappingLabels) notes.add('互动图中存在重叠的文字标注，请核对阅读效果。');
    };
    await observe('初始画面');
    if (native) {
      probes = await exerciseNativeControls(frame, observe, failed);
      if (await failed()) notes.add('互动页调整控件时出现运行错误，请核对操作结果。');
    } else if (await frame.evaluate(exerciseNumericControl)) {
      // Give change handlers, rAF and rejected promises a turn, including
      // those which do not throw until the first learner manipulation.
      await page.waitForTimeout(100);
      await observe('调整控件后');
      if (exception || (await page.evaluate(() => (window as unknown as Host).audit.failed))) {
        notes.add('互动页调整控件时出现运行错误，请核对操作结果。');
      }
    }
  }
  if (missingRuntime) throw Error('缺少本地互动运行资源');
  return { verified: status.ready && !(await failed()) && !issues.length, issues, emptyButton, notes: [...notes], probes };
}

/** Player-owned native pages do not have the legacy lifecycle or DOM target
 * contract. These checks describe what was witnessed, never change HTML or
 * authorize recovery of another document. */
export async function auditNativeInteractivePage(
  content: GeneratedInteractiveContent, signal?: AbortSignal,
): Promise<InteractiveRuntimeAudit> {
  try {
    const { verified, probes, emptyButton, notes } = await audit(content, [], signal);
    if (emptyButton) notes.push('互动图中的按钮缺少可点击的图形范围，请核对鼠标与触屏操作。');
    const observed = probes.some(p => p.changed.length);
    const visible = probes.some(p => p.changed.some(channel => channel !== 'observation'));
    const status = !verified ? 'runtime-error' : !probes.length ? 'not-probed'
      : visible ? 'observed' : observed ? 'observation-only' : 'unchanged';
    if (status === 'observation-only') {
      notes.push('仅检测到观察数据变化，未核实可见反馈，请确认实际图形和读数随操作更新。');
    }
    if (status === 'unchanged') notes.push('试操作后未观测到图形、读数或观察数据变化，请在预览中核对操作反馈。');
    if (verified && content.widgetType === 'visualization3d' && probes.length) {
      notes.push('三维视角变化不能证明改变了模型，请核对观察或操作是否符合本页学习目标。');
    } else if (verified && probes.length && probes.every(p => p.control === 'button') && content.widgetType === 'simulation') {
      notes.push('自动检查仅试到了按钮，请确认学生能否自行改变实验对象或条件。');
    }
    return { status, probes, warnings: notes };
  } catch {
    signal?.throwIfAborted();
    return { status: 'unavailable', probes: [], warnings: ['本地浏览器未完成互动实测，请打开预览核对初始画面和操作。'] };
  }
}

async function audit(content: GeneratedInteractiveContent, targetIds: string[], signal?: AbortSignal) {
  signal?.throwIfAborted();
  return withGenerationResource('browser', () => measureGenerationPhase('browser', async () => {
    let timer: NodeJS.Timeout | undefined;
    let cancel: (() => void) | undefined;
    const start = Date.now();
    const browser = await chromium.launch({ headless: true, chromiumSandbox: true, timeout: 5000,
      executablePath: process.env.OPENPBL_CHROMIUM_EXECUTABLE_PATH?.trim() || undefined,
      args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND',
        '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'] });
    try {
      signal?.throwIfAborted();
      const deadline = new Promise<never>((_, reject) => {
        cancel = () => reject(new Error('浏览器检查已中止'));
        signal?.addEventListener('abort', cancel, { once: true });
        const limit = content.activityLifecycle === 'openmaic-native-v1' ? 10_000 : 5000;
        timer = setTimeout(() => reject(new Error('浏览器检查超时')), Math.max(1, limit - (Date.now() - start)));
      });
      return await Promise.race([inspect(browser, content, targetIds), deadline]);
    } finally {
      clearTimeout(timer);
      if (cancel) signal?.removeEventListener('abort', cancel);
      await browser.close().catch(() => {});
    }
  }), { signal });
}

/** Scope receipts to one assembly. Reuse the same proof when the manuscript
 * binds to the exact content checked before checkpointing. A later assembly
 * checks restored drafts again, with no mutation to the checkpoint identity. */
export function createInteractiveMountVerifier(diagnostic: (message: string) => void, signal?: AbortSignal): VerifyInteractiveMount {
  const cache = new Map<string, Promise<VerifiedInteractiveMount | undefined>>();
  return async (content, targetIds, staticIssues) => {
    if (content.executionPolicy !== 'learner-paced-v1') return;
    const playerOwned = content.activityLifecycle === 'player-managed-v1';
    // An authored diagram can have its own lifecycle. Observe its graphics,
    // but never use a mount receipt to bypass its mandatory script checks.
    if (!playerOwned && content.widgetType !== 'diagram') return;
    const { html, initialVisibleTargetIds } = content;
    const issues = staticIssues ?? findInteractiveRuntimeContractIssues(html, { activityLifecycle: content.activityLifecycle,
      requiredTargetIds: targetIds });
    // Parsing and authored lifecycle failures are never eligible for deferral.
    if (issues.some(issue => !issue.startsWith('missing teaching target:') && !issue.startsWith('expected one enabled native button'))) return;
    const dynamic = issues.length > 0 && /<script\b/i.test(html);
    const suspectHitArea = /<(?:path|g)\b[^>]*\brole\s*=\s*["']?button\b/iu.test(html);
    const visualModel = /<script\b/i.test(html) && (content.widgetType === 'simulation' || content.widgetType === 'diagram'
      || /<(?:svg|canvas|output|select)\b|<input\b[^>]*\btype\s*=\s*["']?range\b/iu.test(html));
    if (!dynamic && !suspectHitArea && !visualModel) return;
    const key = JSON.stringify([html, initialVisibleTargetIds, targetIds, playerOwned]);
    if (!cache.has(key)) {
      cache.set(key, audit(content, targetIds, signal).then(({ verified, issues, emptyButton, notes }) => {
        for (const note of notes) diagnostic(note);
        if (emptyButton) diagnostic('互动图中的按钮缺少可点击的图形范围，请核对鼠标与触屏操作。');
        if (verified && playerOwned) return { html, targetIds: [...targetIds] };
        if (issues.length) diagnostic('互动页面加载后仍有控件或讲解目标缺失：' + issues.join('；'));
      }).catch(() => {
        signal?.throwIfAborted();
        diagnostic('无法完成互动页面的本地运行检查，保留原有静态检查结果。');
        return undefined;
      }));
    }
    return cache.get(key);
  };
}
