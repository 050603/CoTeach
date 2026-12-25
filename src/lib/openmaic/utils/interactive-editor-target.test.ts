// @vitest-environment node
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { describe, expect, it } from 'vitest';
import { patchHtmlForIframe } from './iframe';

describe.runIf(process.env.OPENPBL_INTERACTIVE_BROWSER_TEST === '1')('live classroom teaching surfaces', () => {
  it('verifies the actual editor and an empty live region without accepting hidden or unrelated nodes', async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ offline: true });
      const editor = readFileSync('node_modules/codemirror/lib/codemirror.js').toString('base64');
      const stylesheet = readFileSync('node_modules/codemirror/lib/codemirror.css', 'utf8');
      const mounted = `<style>${stylesheet}</style><textarea id="work">x = 1</textarea>
        <script src="data:text/javascript;base64,${editor}"></script>
        <script>var cm=CodeMirror.fromTextArea(document.getElementById('work'));
          cm.getInputField().id='work';</script>`;
      const check = (body: string, managed = true) => page.evaluate(html => new Promise<string>(resolve => {
        const frame = document.createElement('iframe');
        frame.setAttribute('sandbox', 'allow-scripts');
        frame.width = '640';
        frame.height = '480';
        function ready(event: MessageEvent) {
          if (event.source !== frame.contentWindow || !['activity-ready', 'runtime-error'].includes(event.data?.kind)) return;
          window.removeEventListener('message', ready);
          resolve(event.data.kind);
          frame.remove();
        }
        window.addEventListener('message', ready);
        frame.srcdoc = html;
        document.body.appendChild(frame);
      }), patchHtmlForIframe(body, { executionPolicy: 'learner-paced-v1', activityLifecycle: managed ? 'player-managed-v1' : undefined,
        initialVisibleTargetIds: ['work'] }));
      expect(await check(mounted)).toBe('activity-ready');
      const ready = '<script>window.__maicActivity.ready()</script>';
      expect(await check(mounted + ready, false)).toBe('activity-ready');
      expect(await check(mounted + '<style>.CodeMirror{display:none}</style>' + ready, false)).toBe('runtime-error');
      expect(await check(mounted + '<style>.CodeMirror{display:none}</style>')).toBe('runtime-error');
      expect(await check('<textarea id="work" style="display:none"></textarea><div class="CodeMirror">Text</div>'))
        .toBe('runtime-error');
      const list = '<p data-maic-feedback>Run to see the steps.</p><ol id="work" aria-live="polite"></ol>';
      expect(await check(list)).toBe('activity-ready');
      expect(await check(list + ready, false)).toBe('activity-ready');
      for (const hidden of ['hidden', 'style="height:0"', 'style="display:none"', 'style="opacity:0"']) {
        expect(await check(list.replace('<ol ', '<ol ' + hidden + ' '))).toBe('runtime-error');
      }
      expect(await check(list.replace(' data-maic-feedback', ''))).toBe('runtime-error');
      expect(await check(list.replace('<p ', '<p hidden '))).toBe('runtime-error');
      expect(await check(list + '<div style="position:fixed;inset:0;background:white"></div>')).toBe('runtime-error');
    } finally { await browser.close(); }
  }, 30_000);
});
