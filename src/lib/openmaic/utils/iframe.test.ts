import { afterEach, describe, expect, it, vi } from 'vitest';
import { patchHtmlForIframe } from './iframe';

describe('patchHtmlForIframe activity bridge', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('maps sandbox runtime dependencies once without changing external URLs behind WebVPN', () => {
    const prefix = '/https/77726476706e69737468656265737421abc123';
    vi.stubGlobal('location', new URL('https://webvpn.bnu.edu.cn' + prefix + '/student/ai-learning/example'));
    try {
      const page = patchHtmlForIframe('<script src="https://cdn.jsdelivr.net/pyodide/v0.25.0/full/pyodide.js"></script>' +
        '<script>loadPyodide()</script><img src="https://external.invalid/api/openmaic/interactive-runtime/image">' +
        '<link href="' + prefix + '/api/openmaic/interactive-runtime/katex/0.18.2/katex.min.css">');
      expect(page).toContain(prefix + '/api/openmaic/interactive-runtime/pyodide/0.25.0/pyodide.js');
      expect(page).toContain("new URL('" + prefix + '/api/openmaic/interactive-runtime/pyodide/0.25.0/');
      expect(page).toContain('https://external.invalid/api/openmaic/interactive-runtime/image');
      expect(page).not.toContain(prefix + prefix);
    } finally { vi.unstubAllGlobals(); }
  });

  it('retains upstream library versions and maps the code template behind WebVPN', () => {
    const prefix = '/https/77726476706e69737468656265737421abc123';
    const template = '<script type="importmap">{"imports":{"three":"/vendor/interactive/three@0.160.0/build/three.module.js"}}</script>'
      + '<script src="https://cdn.jsdelivr.net/npm/codemirror@5.65.20/mode/python/python.js"></script>'
      + '<script src="https://cdn.jsdelivr.net/pyodide/v0.26.2/full/pyodide.js"></script>'
      + '<script src="/vendor/interactive/@tailwindcss/browser@4.1.18/dist/index.global.js"></script>'
      + '<img src="https://other.example/vendor/interactive/logo.png">';
    const options = { executionPolicy: 'learner-paced-v1', activityLifecycle: 'openmaic-native-v1' } as const;
    vi.stubGlobal('location', new URL('https://webvpn.bnu.edu.cn' + prefix + '/student/ai-learning/example'));
    try {
      const html = patchHtmlForIframe(template, options);
      expect(html).toContain(prefix + '/vendor/interactive/three@0.160.0/build/three.module.js');
      expect(html).toContain(prefix + '/vendor/interactive/@tailwindcss/browser@4.1.18/dist/index.global.js');
      expect(html).toContain(prefix + '/api/openmaic/interactive-runtime/codemirror/5.65.16/mode/python/python.js');
      expect(html).toContain(prefix + '/api/openmaic/interactive-runtime/pyodide/0.25.0/pyodide.js');
      expect(html).toContain('https://other.example/vendor/interactive/logo.png');
    } finally { vi.unstubAllGlobals(); }
  });

  it('waits for the upstream drawing promise, applies the latest projected values, and leaves page steps alone', async () => {
    const page = runPage('<input id="amount" type="range" value="5"><button id="finish-btn">Next step</button>'
      + '<script>window.__openmaicWaitForStaticRuntime(new Promise(done => window.finishDraw = done))</script>',
    { executionPolicy: 'learner-paced-v1', activityLifecycle: 'openmaic-native-v1', documentRevision: 'native' });
    const frame = page.document.defaultView!;
    vi.spyOn(frame, 'requestAnimationFrame').mockImplementation(callback => { callback(0); return 1; });
    const events = () => vi.mocked(frame.parent.postMessage).mock.calls.map(([m]) => m);
    frame.dispatchEvent(new Event('load'));
    expect(events().some(m => m.kind === 'activity-ready')).toBe(false);
    for (const value of ['32', '68']) {
      frame.dispatchEvent(new MessageEvent('message', { source: frame.parent, data: {
        __maicInteractive: true, kind: 'apply-state', state: { amount: { value } },
      } }));
    }
    (frame as unknown as { finishDraw: () => void }).finishDraw();
    await vi.runAllTimersAsync();
    expect(events()).toContainEqual(expect.objectContaining({ kind: 'activity-ready', documentRevision: 'native' }));
    expect(page.document.querySelector('input')?.value).toBe('68');
    page.document.querySelector('button')!.click();
    expect(page.signals()).toEqual([]);
    expect(events().some(m => m.kind === 'state-broadcast')).toBe(false);
  });

  function runPage(html: string, options?: Parameters<typeof patchHtmlForIframe>[1]) {
    vi.useFakeTimers();
    const iframe = document.createElement('iframe');
    document.body.appendChild(iframe);
    const frameWindow = iframe.contentWindow!;
    const post = vi.spyOn(frameWindow.parent, 'postMessage').mockImplementation(() => undefined);
    const frameDocument = frameWindow.document;
    const listeners = vi.spyOn(frameDocument, 'addEventListener');
    frameDocument.documentElement.innerHTML = patchHtmlForIframe(html, options);
    for (const script of frameDocument.querySelectorAll('script:not([src])')) {
      new Function('window', 'document', script.textContent ?? '')(frameWindow, frameDocument);
    }
    return { document: frameDocument, activityClick: listeners.mock.calls.find(([type, listener]) => type === 'click' && typeof listener === 'function' && listener.name !== 'retainLearnerAction')?.[1] as EventListener,
      learnerAction: listeners.mock.calls.find(([type, listener]) => type === 'change' && typeof listener === 'function' && listener.name === 'retainLearnerAction')?.[1] as EventListener, signals: () => post.mock.calls
      .map(([message]) => message)
      .filter((message) => message?.kind === 'activity-complete' || message?.kind === 'activity-reset') };
  }

  it('retains trusted iframe controls without raw text or credentials and skips scripted input', () => {
    const page = runPage('<input id="reason"><input id="password" type="password"><input id="api-key"><button id="run">Run</button>', { documentRevision: 'current' });
    const frameWindow = page.document.defaultView!;
    const post = vi.mocked(frameWindow.parent.postMessage);
    const input = page.document.querySelector<HTMLInputElement>('#reason')!;
    input.value = 'actual learner text';
    page.learnerAction({ isTrusted: false, type: 'change', target: input } as unknown as Event);
    expect(post.mock.calls.filter(([message]) => message.kind === 'learner-action')).toHaveLength(0);
    page.learnerAction({ isTrusted: true, type: 'change', target: input } as unknown as Event);
    for (const id of ['password', 'api-key']) page.learnerAction({ isTrusted: true, type: 'change', target: page.document.getElementById(id) } as unknown as Event);
    const actions = post.mock.calls.filter(([message]) => message.kind === 'learner-action');
    expect(actions).toEqual([[expect.objectContaining({ documentRevision: 'current', kind: 'learner-action', action: { event: 'change', control: 'reason', inputType: 'text', textLength: 19 } }), '*']]);
    expect(JSON.stringify(actions)).not.toContain(input.value);
  });

  it('exposes an explicit completion/reset API before generated page scripts', () => {
    const html = '<html><head></head><body><script>window.generatedPageLoaded = true;</script></body></html>';
    const patched = patchHtmlForIframe(html);

    expect(patched).toContain('window.__maicActivity');
    expect(patched).toContain("complete: function (payload) { postActivity('activity-complete', payload); }");
    expect(patched).toContain("reset: function () { postActivity('activity-reset'); }");
    expect(patched.indexOf('window.__maicActivity')).toBeLessThan(
      patched.indexOf('window.generatedPageLoaded'),
    );
  });

  it.each([
    '<!doctype html><html><!-- Example: <head> --><head data-example="a > b"></head>',
    "<!doctype HTML><HTML><HEAD data-example='a > b'></HEAD>",
    '<!doctype html><!-- Example: <head> --><html>',
  ])('injects executable host shims after the whole document prefix %s', prefix => {
    const page = runPage(prefix + '<body><script>window.__maicActivity.complete();</script></body></html>');

    expect(page.signals().map(message => message.kind)).toEqual(['activity-complete']);
  });

  it('does not publish player-owned navigation from authored API calls or synthetic clicks', () => {
    const page = runPage(`<button type="button" data-activity-reset>重置</button>
      <button type="button" data-activity-complete>完成探索</button>
      <script>
      const original = window.__maicActivity;
      window.__maicActivity = window.__maicActivity || {};
      original.ready(); original.reset(); original.complete({responses:{score:1}});
      document.querySelector('[data-activity-complete]').click();
      </script>`, { activityLifecycle: 'player-managed-v1', executionPolicy: 'learner-paced-v1' });
    vi.runAllTimers();
    expect(page.signals()).toEqual([]);
  });

  it('keeps player-managed navigation available during a native resize notification', () => {
    const page = runPage('<button type="button" data-activity-reset>重置</button>',
      { activityLifecycle: 'player-managed-v1', executionPolicy: 'learner-paced-v1' });
    const frameWindow = page.document.defaultView!;
    const reset = page.document.querySelector('button')!;
    const resize = () => frameWindow.dispatchEvent(new ErrorEvent('error', {
      message: 'ResizeObserver loop completed with undelivered notifications.',
    }));
    resize();
    frameWindow.dispatchEvent(new Event('load'));
    frameWindow.dispatchEvent(new Event('resize'));
    vi.runAllTimers();
    const click = () => page.activityClick({ isTrusted: true, target: reset, defaultPrevented: false } as unknown as Event);
    click();
    resize();
    vi.runAllTimers();
    expect(page.signals().map(message => message.kind)).toEqual(['activity-reset']);

    click();
    frameWindow.dispatchEvent(new ErrorEvent('error', { message: 'Reset failed', error: new Error('Reset failed') }));
    vi.runAllTimers();
    expect(page.signals()).toHaveLength(1);
  });

  it('dispatches real host events through generated standalone defaults', () => {
    const page = runPage(`<script>
      window.__maicActivity = window.__maicActivity || {};
      if (typeof window.__maicActivity.ready !== 'function') { window.__maicActivity.ready = function(){}; }
      if (typeof window.__maicActivity.complete !== 'function') { window.__maicActivity.complete = function(){}; }
      if (typeof window.__maicActivity.reset !== 'function') { window.__maicActivity.reset = function(){}; }
      window.__maicActivity.ready();
      window.__maicActivity.complete({responses: {reason: '实际学生解释'}});
      window.__maicActivity.reset();
    </script>`, { documentRevision: 'standalone-defaults', executionPolicy: 'learner-paced-v1' });
    expect(page.signals().map(message => message.kind)).toEqual(['activity-complete', 'activity-reset']);
    expect(page.signals()[0]).toMatchObject({ documentRevision: 'standalone-defaults', responses: { reason: '实际学生解释' } });
  });

  it('keeps fresh authored alias handlers in charge of completion and reset', () => {
    const page = runPage(`<input id="evidence"><button data-activity-complete>完成</button>
      <button data-activity-reset>重置</button><script>
      function notify(method) { const api = window.__maicActivity; if (api) api[method](); }
      document.querySelector('[data-activity-complete]').addEventListener('click', () => {
        if (document.querySelector('input').value) notify('complete');
      });
      document.querySelector('[data-activity-reset]').addEventListener('click', () => notify('reset'));
    </script>`, { executionPolicy: 'learner-paced-v1' });
    const finish = page.document.querySelector<HTMLButtonElement>('[data-activity-complete]')!;
    finish.click();
    vi.runAllTimers();
    expect(page.signals()).toEqual([]);
    page.document.querySelector('input')!.value = '有效证据';
    finish.click();
    page.document.querySelector<HTMLButtonElement>('[data-activity-reset]')!.click();
    vi.runAllTimers();
    expect(page.signals().map(message => message.kind)).toEqual(['activity-complete', 'activity-reset']);
  });

  it('reports authored readiness and replays it for a parent that subscribed late', () => {
    const page = runPage('<main>准备操作</main><script>window.__maicActivity.ready();</script>');
    const frameWindow = page.document.defaultView!;
    const post = vi.mocked(frameWindow.parent.postMessage);
    expect(post.mock.calls.filter(([message]) => message?.kind === 'activity-ready')).toHaveLength(1);
    frameWindow.dispatchEvent(new MessageEvent('message', { data: { __maicActivityStatusRequest: true } }));
    expect(post.mock.calls.filter(([message]) => message?.kind === 'activity-ready')).toHaveLength(2);
  });

  it('retains real source-keyed learner values in completion payloads', () => {
    const page = runPage('<textarea id="reason"></textarea><script>window.__maicActivity.complete({responses:{reason:"两个主体共同改变状态",comparison:["前","后"]}});</script>', { executionPolicy: 'learner-paced-v1' });
    expect(page.signals()).toEqual([expect.objectContaining({ kind: 'activity-complete', responses: {
      reason: '两个主体共同改变状态', comparison: ['前', '后'],
    } })]);
  });

  it('carries document identity on lifecycle, error, and replay messages', () => {
    const page = runPage('<script>window.__maicActivity.ready();window.__maicActivity.complete();</script>', { documentRevision: 'document-2' });
    const frameWindow = page.document.defaultView!;
    const post = vi.mocked(frameWindow.parent.postMessage);
    frameWindow.dispatchEvent(new CustomEvent('maic-activity-error', { detail: 'late error' }));
    frameWindow.dispatchEvent(new MessageEvent('message', { data: { __maicErrorReplayRequest: true, __maicActivityStatusRequest: true } }));
    expect(post.mock.calls.length).toBeGreaterThan(3);
    expect(post.mock.calls.every(([message]) => message?.documentRevision === 'document-2')).toBe(true);
    expect(post.mock.calls.some(([message]) => message?.kind === 'runtime-error')).toBe(true);
  });

  it.each([false, true])('recognizes a labelled transparent switch unless its label is hidden (%s)', hidden => {
    const page = runPage('<label for="force">显示力箭头<input id="force" style="opacity:0" type="checkbox"></label>',
      { initialVisibleTargetIds: ['force'] });
    const input = page.document.getElementById('force')!;
    const label = input.parentElement!;
    label.hidden = hidden;
    const rect = { x: 5, y: 5, left: 5, top: 5, right: 35, bottom: 25, width: 30, height: 20 } as DOMRect;
    for (const node of [label, input]) vi.spyOn(node, 'getBoundingClientRect').mockReturnValue(rect);
    const frame = page.document.defaultView! as unknown as { __maicActivity: { ready: () => void } };
    frame.__maicActivity.ready();
    expect(vi.mocked(page.document.defaultView!.parent.postMessage).mock.calls.some(([message]) => message?.kind === 'activity-ready')).toBe(!hidden);
  });

  it('keeps a missing or hidden planned initial target unready', () => {
    const page = runPage('<section id="task" hidden>操作对象</section>', { initialVisibleTargetIds: ['task'] });
    const frameWindow = page.document.defaultView!;
    const post = vi.mocked(frameWindow.parent.postMessage);
    const activity = (frameWindow as unknown as { __maicActivity: { ready: () => void } }).__maicActivity;
    activity.ready();
    expect(post.mock.calls.some(([message]) => message?.kind === 'activity-ready')).toBe(false);
    expect(post.mock.calls.some(([message]) => message?.errorKind === 'initial-view')).toBe(true);
    page.document.querySelector('section')!.hidden = false;
    vi.spyOn(page.document.querySelector('section')!, 'getBoundingClientRect').mockReturnValue({
      left: 0, top: 1200, width: 200, height: 100, x: 0, y: 1200, bottom: 1300, right: 200, toJSON() {},
    });
    activity.ready();
    expect(post.mock.calls.filter(([message]) => message?.kind === 'activity-ready')).toHaveLength(1);
  });

  it('samples sparse SVG marks in screen coordinates and requires an unobstructed paint hit', () => {
    const page = runPage('<svg><g id="orbit"><path/><ellipse style="fill:none;stroke:blue;stroke-width:2"/></g><rect/></svg>', {
      initialVisibleTargetIds: ['orbit'],
    });
    const frame = page.document.defaultView!;
    const group = page.document.querySelector('g')!, mark = page.document.querySelector('ellipse')!;
    const emptyPath = page.document.querySelector('path')!, mask = page.document.querySelector('rect')!;
    const rect = new frame.DOMRect(20, 20, 180, 120);
    for (const node of [group, emptyPath, mark]) vi.spyOn(node, 'getBoundingClientRect').mockReturnValue(rect);
    Object.assign(emptyPath, { getScreenCTM: () => ({}), getTotalLength: () => { throw Error('empty path'); }, getPointAtLength: vi.fn() });
    const matrix = { a: 2, d: 2, e: 10, f: 5 };
    const project = vi.fn(() => ({ x: 20, y: 80 }));
    Object.assign(mark, { getScreenCTM: () => matrix, getTotalLength: () => 50, getPointAtLength: () => ({ matrixTransform: project }) });
    let covered = true;
    Object.defineProperty(page.document, 'elementsFromPoint', { value: (x: number, y: number) =>
      x === 20 && y === 80 ? (covered ? [mask, mark] : [mark]) : [group.parentElement] });
    const activity = (frame as unknown as { __maicActivity: { ready: () => void } }).__maicActivity;
    const ready = () => vi.mocked(frame.parent.postMessage).mock.calls.filter(([m]) => m.kind === 'activity-ready');
    activity.ready();
    expect(project).toHaveBeenCalledWith(matrix);
    expect(ready()).toHaveLength(0);
    covered = false;
    mark.style.opacity = '0';
    activity.ready();
    expect(ready()).toHaveLength(0);
    mark.style.opacity = '1';
    activity.ready();
    expect(ready()).toHaveLength(1);
  });

  it('keeps declarative completion and reset controls as compatibility fallbacks', () => {
    const patched = patchHtmlForIframe('<main></main>');

    expect(patched).toContain('[data-activity-complete]');
    expect(patched).toContain('[data-activity-reset]');
    expect(patched).toContain("postActivity('activity-complete', payload)");
    expect(patched).toContain("postActivity('activity-reset')");
  });

  it.each([
    { name: 'partially exposed control', targetTop: 530, targetHeight: 60, scrollHeight: 600, ready: true },
    { name: 'control reachable above a sticky toolbar', targetTop: 560, targetHeight: 30, scrollHeight: 1400, ready: true },
    { name: 'full-screen mask', targetTop: 560, targetHeight: 30, scrollHeight: 1400, mask: true, ready: false },
    { name: 'locked scroll container', targetTop: 560, targetHeight: 30, scrollHeight: 1400, locked: true, ready: false },
    { name: 'insufficient scroll range', targetTop: 560, targetHeight: 30, scrollHeight: 620, ready: false },
    { name: 'fixed control under the toolbar', targetTop: 560, targetHeight: 30, scrollHeight: 1400, fixed: true, ready: false },
    { name: 'control outside a clipped ancestor', targetTop: 560, targetHeight: 30, scrollHeight: 1400, clipped: true, ready: false },
    { name: 'modal with a full-screen backdrop', targetTop: 280, targetHeight: 30, scrollHeight: 1400, modal: true, ready: false },
  ])('checks initial availability without moving a $name', (fixture) => {
    const page = runPage('<div id="clip"><button id="task">选择并说明</button></div><div id="toolbar"></div><div id="backdrop"></div>', {
      initialVisibleTargetIds: ['task'], executionPolicy: 'learner-paced-v1',
    });
    const frameWindow = page.document.defaultView!, body = page.document.body;
    const target = page.document.getElementById('task')!, toolbar = page.document.getElementById('toolbar')!;
    const clip = page.document.getElementById('clip')!, backdrop = page.document.getElementById('backdrop')!;
    const rect = (top: number, height: number) => ({ left: 20, right: 220, width: 200, top, bottom: top + height,
      x: 20, y: top, height, toJSON() {} });
    Object.defineProperties(frameWindow, { innerHeight: { configurable: true, value: 600 }, innerWidth: { configurable: true, value: 1000 } });
    Object.defineProperties(body, { scrollHeight: { configurable: true, value: fixture.scrollHeight },
      clientHeight: { configurable: true, value: 600 }, scrollTop: { configurable: true, writable: true, value: 0 } });
    body.style.overflowY = fixture.locked ? 'hidden' : 'auto';
    if (fixture.fixed) target.style.position = 'fixed';
    if (fixture.clipped) clip.style.overflowY = 'hidden';
    toolbar.style.position = fixture.mask || fixture.modal ? 'fixed' : 'sticky';
    backdrop.style.position = 'fixed';
    vi.spyOn(target, 'getBoundingClientRect').mockReturnValue(rect(fixture.targetTop, fixture.targetHeight));
    vi.spyOn(body, 'getBoundingClientRect').mockReturnValue(rect(0, 600));
    vi.spyOn(clip, 'getBoundingClientRect').mockReturnValue(rect(0, fixture.clipped ? 400 : fixture.scrollHeight));
    vi.spyOn(toolbar, 'getBoundingClientRect').mockReturnValue(rect(fixture.mask ? 0 : fixture.modal ? 250 : 550, fixture.mask ? 600 : fixture.modal ? 100 : 50));
    vi.spyOn(backdrop, 'getBoundingClientRect').mockReturnValue(rect(0, 600));
    Object.defineProperty(page.document, 'elementsFromPoint', { configurable: true, value: (_x: number, y: number) => {
      if (fixture.mask || fixture.modal && y >= 250 && y <= 350 || !fixture.modal && y >= 550) return [toolbar, target, body];
      if (fixture.modal) return [backdrop, body];
      return y >= fixture.targetTop && y <= fixture.targetTop + fixture.targetHeight ? [target, body] : [body];
    } });
    const scroll = vi.fn();
    Object.defineProperty(target, 'scrollIntoView', { configurable: true, value: scroll });
    const activity = (frameWindow as unknown as { __maicActivity: { ready: () => void } }).__maicActivity;
    activity.ready();
    const messages = vi.mocked(frameWindow.parent.postMessage).mock.calls.map(([message]) => message);
    expect(messages.some(message => message?.kind === 'activity-ready')).toBe(fixture.ready);
    expect(messages.some(message => message?.errorKind === 'initial-view')).toBe(!fixture.ready);
    expect(body.scrollTop).toBe(0);
    expect(scroll).not.toHaveBeenCalled();
  });

  it('scrolls adopted narration targets into view once and preserves legacy/unplanned targets', () => {
    const page = runPage('<section id="task">操作对象</section><section id="other">其他对象</section>', {
      initialVisibleTargetIds: ['task'], executionPolicy: 'learner-paced-v1',
    });
    const frameWindow = page.document.defaultView!;
    const target = page.document.getElementById('task')!;
    let top = 1200;
    vi.spyOn(target, 'getBoundingClientRect').mockImplementation(() => ({
      top, bottom: top + 100, left: 0, right: 200, width: 200, height: 100, x: 0, y: top, toJSON() {},
    }));
    const scroll = vi.fn(() => { top = 100; });
    Object.defineProperty(target, 'scrollIntoView', { value: scroll });
    const highlight = (selector: string) => frameWindow.dispatchEvent(new MessageEvent('message', {
      source: frameWindow.parent, data: { type: 'HIGHLIGHT_ELEMENT', target: selector },
    }));
    highlight('#task');
    highlight('#task');
    highlight('#other');
    expect(scroll).toHaveBeenCalledExactlyOnceWith({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    const legacy = runPage('<section id="task">旧页面</section>', { initialVisibleTargetIds: ['task'] });
    const legacyScroll = vi.fn();
    Object.defineProperty(legacy.document.getElementById('task'), 'scrollIntoView', { value: legacyScroll });
    legacy.document.defaultView!.dispatchEvent(new MessageEvent('message', {
      source: legacy.document.defaultView!.parent, data: { type: 'HIGHLIGHT_ELEMENT', target: '#task' },
    }));
    expect(legacyScroll).not.toHaveBeenCalled();
  });

  it('does not treat an arbitrary form submission or answer check as mastery', () => {
    const patched = patchHtmlForIframe('<form><button type="submit">Check</button></form>');

    expect(patched).not.toContain('button[type="submit"]');
    expect(patched).not.toContain('#check-answer');
    expect(patched).not.toContain("document.addEventListener('submit'");
  });

  it('keeps a rejected attempt pending and dispatches authored completion only once after valid work', async () => {
    const page = runPage(`<html><head></head><body>
      <input id="evidence"><p id="feedback"></p>
      <button data-activity-complete>Submit</button>
      <button data-activity-reset>Reset</button>
      <script>
        document.querySelector('[data-activity-complete]').addEventListener('click', function () {
          if (!document.querySelector('input').value) {
            document.querySelector('p').textContent = 'Produce evidence first';
            return;
          }
          window.__maicActivity.complete();
        });
        document.querySelector('[data-activity-reset]').addEventListener('click', function () {
          document.querySelector('input').value = '';
          window.__maicActivity.reset();
        });
      </script></body></html>`);

    page.document.querySelector<HTMLButtonElement>('[data-activity-complete]')!.click();
    await vi.advanceTimersByTimeAsync(1);
    expect(page.document.querySelector('p')!.textContent).toBe('Produce evidence first');
    expect(page.signals()).toEqual([]);

    page.document.querySelector('input')!.value = 'A baseline and a changed condition';
    page.document.querySelector<HTMLButtonElement>('[data-activity-complete]')!.click();
    await vi.advanceTimersByTimeAsync(1);
    expect(page.signals().map((message) => message.kind)).toEqual(['activity-complete']);

    page.document.querySelector<HTMLButtonElement>('[data-activity-reset]')!.click();
    await vi.advanceTimersByTimeAsync(1);
    expect(page.document.querySelector('input')!.value).toBe('');
    expect(page.signals().map((message) => message.kind)).toEqual(['activity-complete', 'activity-reset']);
  });

  it.each(['window.__maicActivity[kind]();', 'window["__maicActivity"][kind]();'])(
    'honors lifecycle forwarding helpers (%s) instead of completing their rejected attempts', async (dispatch) => {
    const page = runPage(`<button data-activity-complete>Submit</button><script>
      function activity(kind) { ${dispatch} }
      document.querySelector('button').addEventListener('click', function () {
        if (document.body.dataset.ready !== 'true') return;
        activity('complete');
      });
    </script>`);
    page.document.querySelector('button')!.click();
    await vi.advanceTimersByTimeAsync(1);
    expect(page.signals()).toEqual([]);
    page.document.body.dataset.ready = 'true';
    page.document.querySelector('button')!.click();
    await vi.advanceTimersByTimeAsync(1);
    expect(page.signals().map((message) => message.kind)).toEqual(['activity-complete']);
  });

  it('preserves legacy declarative completion and reset, including cancellation', async () => {
    const page = runPage(`<button data-complete>Continue</button><button id="reset-btn">Reset</button>`);
    const complete = page.document.querySelector<HTMLButtonElement>('[data-complete]')!;
    complete.addEventListener('click', (event) => event.preventDefault(), { once: true });
    complete.click();
    await vi.advanceTimersByTimeAsync(1);
    expect(page.signals()).toEqual([]);
    complete.click();
    await vi.advanceTimersByTimeAsync(1);
    page.document.querySelector<HTMLButtonElement>('#reset-btn')!.click();
    await vi.advanceTimersByTimeAsync(1);
    expect(page.signals().map((message) => message.kind)).toEqual(['activity-complete', 'activity-reset']);
  });
});

describe('patchHtmlForIframe interactive runtimes', () => {
  it.each(['https://unpkg.com/three@0.160.0/', 'https://cdn.jsdelivr.net/npm/three@0.160.0/', '//unpkg.com/three/'])('self-hosts Three.js import maps and addons from %s', (cdn) => {
    const html = `<script type="importmap">{"imports":{"three":"${cdn}build/three.module.js","three/addons/":"${cdn}examples/jsm/"}}</script><script type="module">import { OrbitControls } from '${cdn}addons/controls/OrbitControls.js';</script>`;
    const patched = patchHtmlForIframe(html);
    expect(patched).toContain('"three":"/api/openmaic/interactive-runtime/three/0.160.0/build/three.module.js"');
    expect(patched).toContain('"three/addons/":"/api/openmaic/interactive-runtime/three/0.160.0/examples/jsm/"');
    expect(patched).toContain("import { OrbitControls } from '/api/openmaic/interactive-runtime/three/0.160.0/examples/jsm/controls/OrbitControls.js'");
    expect(patched).not.toContain(cdn);
  });

  it('routes generated Pyodide and CodeMirror assets through the same-origin runtime service', () => {
    const html = `<!doctype html><html><head>
      <link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/codemirror/5.65.16/codemirror.min.css">
      <script src="https://cdnjs.cloudflare.com/ajax/libs/codemirror/5.65.16/codemirror.min.js"></script>
      <script src="https://cdnjs.cloudflare.com/ajax/libs/codemirror/5.65.16/mode/python/python.min.js"></script>
      <script src="https://cdn.jsdelivr.net/pyodide/v0.25.0/full/pyodide.js"></script>
      <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.16.9/dist/katex.min.css">
      <script src="https://cdn.jsdelivr.net/npm/katex@0.16.9/dist/contrib/auto-render.min.js"></script>
    </head><body><script>
      const runtime = await loadPyodide({ indexURL: 'https://cdn.jsdelivr.net/pyodide/v0.25.0/full/' });
    </script></body></html>`;

    const patched = patchHtmlForIframe(html);

    expect(patched).toContain('/api/openmaic/interactive-runtime/codemirror/5.65.16/lib/codemirror.css');
    expect(patched).toContain('/api/openmaic/interactive-runtime/codemirror/5.65.16/lib/codemirror.js');
    expect(patched).toContain('/api/openmaic/interactive-runtime/codemirror/5.65.16/mode/python/python.js');
    expect(patched).toContain('/api/openmaic/interactive-runtime/pyodide/0.25.0/pyodide.js');
    expect(patched).toContain('/api/openmaic/interactive-runtime/katex/0.18.2/katex.min.css');
    expect(patched).toContain('/api/openmaic/interactive-runtime/katex/0.18.2/contrib/auto-render.min.js');
    expect(patched).toContain(
      "indexURL: new URL('/api/openmaic/interactive-runtime/pyodide/0.25.0/', document.baseURI).href",
    );
    expect(patched).not.toContain('cdnjs.cloudflare.com');
    expect(patched).not.toContain('cdn.jsdelivr.net/pyodide');
    expect(patched).not.toContain('cdn.jsdelivr.net/npm/katex');
  });

  it('repairs other generated CDN versions instead of depending on one exact version', () => {
    const html = `<html><head>
      <script src="https://unpkg.com/pyodide@0.27.7/pyodide.js" defer></script>
      <script src="https://cdnjs.cloudflare.com/ajax/libs/codemirror/5.64.0/codemirror.min.js"></script>
      <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.16.22/dist/katex.min.css">
    </head><body><script>
      loadPyodide({ indexURL: "https://unpkg.com/pyodide@0.27.7/" });
    </script></body></html>`;

    const patched = patchHtmlForIframe(html);

    expect(patched).toContain('/api/openmaic/interactive-runtime/pyodide/0.25.0/pyodide.js');
    expect(patched).toContain('/api/openmaic/interactive-runtime/codemirror/5.65.16/lib/codemirror.js');
    expect(patched).toContain('/api/openmaic/interactive-runtime/katex/0.18.2/katex.min.css');
    expect(patched).not.toContain('unpkg.com');
    expect(patched).not.toContain('cdnjs.cloudflare.com');
    expect(patched).not.toContain('cdn.jsdelivr.net');
  });

  it('defines a retryable local Pyodide loader before generated code when the loader is missing', () => {
    const generatedCode = '<script>loadPyodide().then(() => window.ready = true);</script>';
    const patched = patchHtmlForIframe(`<html><head></head><body>${generatedCode}</body></html>`);

    expect(patched).toContain('data-iframe-pyodide-loader');
    expect(patched).toContain("script.src = loaderUrl");
    expect(patched).toContain(
      "runtimeBase = new URL('/api/openmaic/interactive-runtime/pyodide/0.25.0/', document.baseURI).href",
    );
    expect(patched).toContain("safeOptions.indexURL = runtimeBase");
    expect(patched).toContain("loaderPromise = null");
    expect(patched.indexOf('data-iframe-pyodide-loader')).toBeLessThan(
      patched.indexOf(generatedCode),
    );
  });

  it('does not add the Python runtime to interactions that do not execute Python', () => {
    const patched = patchHtmlForIframe(
      '<html><head></head><body><script>window.answer = 42;</script></body></html>',
    );

    expect(patched).not.toContain('data-iframe-pyodide-loader');
    expect(patched).not.toContain('/interactive-runtime/pyodide/pyodide.js');
  });

  it('does not rewrite generated program logic while repairing known runtime asset URLs', () => {
    const source = '<script>const py = await loadPyodide();</script>';
    const patched = patchHtmlForIframe(`<html><head></head><body>${source}</body></html>`);

    expect(patched).toContain(source);
    expect(patched).not.toContain('__maicLoadPyodide');
  });
});
