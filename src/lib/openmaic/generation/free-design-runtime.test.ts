// @vitest-environment node
import { chromium } from 'playwright-core';
import { describe, expect, it } from 'vitest';
import { auditInteractiveBrowser } from '../server/interactive-browser-audit';
import { patchHtmlForIframe } from '../utils/iframe';
import { findInteractiveRuntimeContractIssues } from './interactive-quality';
import { installFreeDesignRuntime } from './free-design-runtime';

const policy = { activityLifecycle: 'player-managed-v1', executionPolicy: 'learner-paced-v1',
  initialVisibleTargetIds: ['position'] } as const;
const script = `
  const slider = document.querySelector('input'), out = document.querySelector('output');
  const seed = { position: 2, markers: [{ x: 3 }] };
  let stops = 0;
  window.maic.mount(seed, state => {
    slider.value = state.position;
    out.textContent = state.position + '/' + state.markers[0].x;
    out.dataset.frozen = Object.isFrozen(window.maic.state.markers[0]);
    out.dataset.stops = stops;
  }, () => ++stops);
  seed.markers[0].x = 42;
  slider.oninput = () => window.maic.set({ position: slider.valueAsNumber });
`;
const lesson = (code = script) => installFreeDesignRuntime(`<!doctype html><html><head></head><body>
  <input id="position" type="range" min="0" max="9"><output></output><p hidden id="detail">Detail</p>
  <button type="button" data-activity-reset>重置</button>
  <button type="button" data-activity-complete>完成</button>
  <script>${code}</script></body></html>`);

it('installs once after sync and before authored code without fabricating lifecycle controls', () => {
  const html = lesson();
  expect(installFreeDesignRuntime(html)).toBe(html);
  const src = patchHtmlForIframe(html, policy);
  expect(src.indexOf('window.__maicSync =')).toBeGreaterThan(0);
  expect(src.indexOf('window.__maicSync =')).toBeLessThan(src.indexOf('data-maic-free-design'));
  expect(src.indexOf('data-maic-free-design')).toBeLessThan(src.indexOf(script));
  const options = { activityLifecycle: policy.activityLifecycle, requiredTargetIds: ['position'] };
  expect(findInteractiveRuntimeContractIssues(html, options)).toEqual([]);
  expect(findInteractiveRuntimeContractIssues(html.replace(/<button.*重置<\/button>/, ''), options)).not.toEqual([]);
});

describe.runIf(process.env.OPENPBL_INTERACTIVE_BROWSER_TEST === '1')('free design in the player', () => {
  it('replays a real operation after reset and reports pages that forgot to mount', async () => {
    const inspect = (html: string) => auditInteractiveBrowser({ ...policy, initialVisibleTargetIds: ['position'], html }, []);
    expect(await inspect(lesson())).toMatchObject({ status: 'checked', errors: [], ready: true,
      operated: true, reset: true, syncReplay: 'restored' });
    expect((await inspect(lesson(''))).errors.join()).toContain('maic.mount');
  }, 15000);

  it('restricts teacher actions, stops and resets, and restores without rebroadcasting', async () => {
    const browser = await chromium.launch({ headless: true, chromiumSandbox: true,
      executablePath: process.env.OPENPBL_CHROMIUM_EXECUTABLE_PATH?.trim() || undefined,
      args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND'] });
    try {
      const ctx = await browser.newContext({ offline: true, serviceWorkers: 'block' });
      const page = await ctx.newPage();
      page.setDefaultTimeout(6000);
      type Host = typeof window & { events: {kind: string; state?: object}[] };
      await page.evaluate(async src => {
        const iframe = document.createElement('iframe');
        iframe.setAttribute('sandbox', 'allow-scripts');
        iframe.width = '800';
        iframe.height = '500';
        (window as Host).events = [];
        window.addEventListener('message', e => {
          if (e.source === iframe.contentWindow && e.data?.__maicInteractive) (window as Host).events.push(e.data);
        });
        await new Promise<void>(resolve => {
          iframe.onload = () => resolve();
          iframe.srcdoc = src;
          document.body.append(iframe);
        });
      }, patchHtmlForIframe(lesson(), policy));
      const frame = page.frames().find(f => f.parentFrame() === page.mainFrame())!;
      await frame.evaluate(() => window.dispatchEvent(new Event('resize')));
      // Message delivery is independent of animation frames in a background tab.
      const waitForMessage = (kind: string) => page.waitForFunction(target =>
        (window as Host).events.some(e => e.kind === target), kind, { polling: 40 });
      await waitForMessage('activity-ready');
      const send = (msg: object) => page.evaluate(d => document.querySelector('iframe')!.contentWindow!.postMessage(d, '*'), msg);
      const events = () => page.evaluate(() => (window as Host).events);
      const output = frame.locator('output');
      expect(await output.textContent()).toBe('2/3');
      expect(await output.getAttribute('data-frozen')).toBe('true');
      await frame.evaluate(() => window.postMessage({ type: 'SET_WIDGET_STATE', state: { markers: [{ x: 9 }] } }, '*'));
      await send({ type: 'SET_WIDGET_STATE', state: { markers: [{ x: NaN }] } });
      await send({ type: 'SET_WIDGET_STATE', state: { position: 5, other: 'ignore' } });
      await frame.getByText('5/3').waitFor();
      await send({ type: 'REVEAL_ELEMENT', target: '#detail' });
      await frame.locator('#detail').waitFor();
      await send({ type: 'HIGHLIGHT_ELEMENT', target: 'position' });
      await send({ type: 'ANNOTATE_ELEMENT', target: '#position', content: '<em>literal</em>' });
      await frame.locator('aside').waitFor();
      expect(await frame.locator('aside').textContent()).toBe('<em>literal</em>');
      expect(await frame.locator('input').evaluate(el => el.getAnimations().length)).toBe(1);
      await frame.locator('input').press('ArrowRight');
      expect(await output.textContent()).toBe('6/3');
      await page.waitForTimeout(250);
      const snapshot = (await events()).filter(e => e.kind === 'state-broadcast').at(-1)?.state;
      expect(snapshot).toMatchObject({ __maicSnapshot: { value: { position: 6 } } });
      await frame.locator('[data-activity-reset]').press('Enter');
      expect(await output.textContent()).toBe('2/3');
      expect(await frame.locator('aside, #detail:visible').count()).toBe(0);
      expect(await output.getAttribute('data-stops')).toBe('1');
      await page.waitForTimeout(250);
      const count = (await events()).length;
      await send({ __maicInteractive: true, kind: 'apply-state', state: snapshot });
      await frame.getByText('6/3').waitFor();
      expect(await output.getAttribute('data-stops')).toBe('2');
      await page.waitForTimeout(250);
      expect(await events()).toHaveLength(count);
      await frame.locator('[data-activity-complete]').press('Enter');
      await waitForMessage('activity-complete');
      expect((await events()).filter(e => /^activity-(reset|complete)$/.test(e.kind)).map(e => e.kind))
        .toEqual(['activity-reset', 'activity-complete']);
    } finally { await browser.close(); }
  }, 15000);
});

describe.runIf(process.env.OPENPBL_INTERACTIVE_BROWSER_TEST === '1')('dynamic classroom bindings', () => {
  it('retains keyboard control through synchronous redraws without overriding authored focus', async () => {
    const browser = await chromium.launch({ headless: true, chromiumSandbox: true,
      executablePath: process.env.OPENPBL_CHROMIUM_EXECUTABLE_PATH?.trim() || undefined });
    try {
      const page = await browser.newPage({ offline: true });
      await page.setContent(lesson(`
        window.maic.mount({n: 2}, function(s) {
          const input = document.createElement('input');
          input.type = 'range'; input.id = 'position'; input.value = s.n;
          input.oninput = () => window.maic.set({n: input.valueAsNumber});
          document.querySelector('input').replaceWith(input);
          if (s.n === 5) document.querySelector('button').focus();
        });
      `));
      await page.locator('input').focus();
      for (const value of [3, 4, 5]) {
        await page.keyboard.press('ArrowRight');
        expect(await page.locator('input').inputValue()).toBe(String(value));
      }
      expect(await page.locator(':focus').getAttribute('data-activity-reset')).toBe('');
    } finally { await browser.close(); }
  }, 15000);

  it('verifies mounted controls and teaching targets without relying on HTML fragments in script text', async () => {
    const host = '<div id="stage"></div><script>window.maic.mount({n:0}, function(){'
      + 'document.querySelector("#stage").innerHTML=\'<button type="button" data-activity-reset>reset</button>'
      + '<button type="button" data-activity-complete>done</button><span id="object">target</span>\';});</script>';
    const inspect = (body: string) => auditInteractiveBrowser({
      html: installFreeDesignRuntime('<!doctype html><html><head></head><body>' + body + '</body></html>'),
      widgetType: 'simulation', activityLifecycle: 'player-managed-v1', executionPolicy: 'learner-paced-v1',
      initialVisibleTargetIds: ['stage'],
    }, [], undefined, true, true, ['stage', 'object']);
    expect(await inspect(host)).toMatchObject({ status: 'checked', ready: true, reset: true, mountedVerified: true, errors: [] });
    for (const malformed of [host.replace('id="object"', 'id="different"'),
      host.replace('data-activity-complete', 'data-activity-complete disabled'),
      host.replace('data-activity-reset', 'data-activity-reset hidden'),
      host + '<div id="object"></div>']) {
      const result = await inspect(malformed);
      expect(result.mountedVerified).toBeUndefined();
      expect(result.errors.join(' ')).toMatch(/mounted/);
    }
  }, 30000);
});
