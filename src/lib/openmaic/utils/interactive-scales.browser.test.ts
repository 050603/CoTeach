// @vitest-environment node
import { chromium, type Browser, type Frame, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { patchHtmlForIframe } from './iframe';

const managed = { executionPolicy: 'learner-paced-v1', activityLifecycle: 'player-managed-v1' } as const;
const needle = '<line id="pointer" x1="50" y1="50" x2="50" y2="30" stroke="red"/>';
const explicit = `<output id="value">-0.5</output><svg viewBox="0 0 100 100">
  <g data-maic-gauge="value" stroke="black">
    <line data-maic-tick="-0.5" x1="20" y1="50" x2="24" y2="50"/>
    <line data-maic-tick="1.5" x1="80" y1="50" x2="76" y2="50"/>
    ${needle.replace('<line ', '<line data-maic-pointer ')}
  </g></svg>`;
const legacy = `<output id="value">60</output><svg viewBox="0 0 100 130"><g>
  <g><circle cx="50" cy="50" r="45"/><text x="50" y="80">Pressure kPa</text>
    <path d="M20 50 A30 30 0 0 1 80 50"/><path d="M20 50 H24 M50 20 V24 M80 50 L76 50"/>
    <text x="12" y="50">10</text><text x="50" y="12">25</text><text x="88" y="50">60</text>
    ${needle}<circle cx="50" cy="50" r="2"/>
  </g><text x="50" y="115"><tspan data-maic-bind="value">60</tspan><tspan> kPa</tspan></text>
</g></svg>`;

it('adds scale support only to managed explorations with relevant SVG elements', () => {
  expect(patchHtmlForIframe(legacy)).not.toContain('data-iframe-scales');
  expect(patchHtmlForIframe(explicit, { executionPolicy: 'learner-paced-v1' })).not.toContain('data-iframe-scales');
  expect(patchHtmlForIframe('<svg><g>' + needle + '</g></svg>', managed)).not.toContain('data-iframe-scales');
  expect(patchHtmlForIframe(explicit, managed)).toContain('data-iframe-scales');
});

describe.runIf(process.env.OPENPBL_INTERACTIVE_BROWSER_TEST === '1')('SVG scale in a sandboxed player', () => {
  let browser: Browser;
  beforeAll(async () => { browser = await chromium.launch(); });
  afterAll(async () => { await browser?.close(); });

  async function mount(page: Page, body: string) {
    await page.setContent('<iframe sandbox="allow-scripts"></iframe>');
    const html = patchHtmlForIframe(`<!doctype html><html><body>${body}</body></html>`, managed);
    await page.evaluate(source => { document.querySelector('iframe')!.srcdoc = source; }, html);
    const frame = page.frames()[1]!;
    await frame.waitForSelector('#pointer', { state: 'attached' });
    await frame.waitForLoadState();
    return frame;
  }

  const tip = async (frame: Frame) => frame.locator('#pointer').evaluate(el =>
    ['x2', 'y2'].map(attr => Number(el.getAttribute(attr))));

  it('uses exact numeric marks, maintains pointer length and follows rerenders', async () => {
    const page = await browser.newPage({ offline: true });
    try {
      const frame = await mount(page, explicit);
      expect(await tip(frame)).toEqual([30, 50]);
      await frame.locator('#value').evaluate(el => { el.textContent = '1.50'; });
      expect(await tip(frame)).toEqual([70, 50]);
      await frame.locator('svg').evaluate(el => { el.replaceWith(el.cloneNode(true)); });
      await frame.locator('#pointer').evaluate(el => {
        el.setAttribute('x2', '50');
        el.setAttribute('y2', '30');
      });
      expect(await tip(frame)).toEqual([70, 50]);
      expect(await frame.locator('#value').textContent()).toBe('1.50');
    } finally { await page.close(); }
  });

  it('aligns the older unambiguous dial to actual marks even for non-uniform values', async () => {
    const page = await browser.newPage({ offline: true });
    try {
      const frame = await mount(page, legacy);
      for (const [value, expected] of [['60', [70, 50]], ['10', [30, 50]], ['25', [50, 30]], ['60', [70, 50]]] as const) {
        await frame.locator('#value').evaluate((node, v) => { node.textContent = v; }, value);
        expect(await tip(frame)).toEqual(expected);
        expect(await frame.locator('tspan').first().textContent()).toBe(value);
      }
    } finally { await page.close(); }
  });

  it.each([
    ['unmapped number', explicit.replace('>-0.5<', '>0<')],
    ['invalid value', explicit.replace('>-0.5<', '>-0.5 kg<')],
    ['ambiguous source', explicit + '<span id="value">-0.5</span>'],
    ['hidden source', explicit.replace('<output', '<output hidden')],
    ['editable source', explicit.replace('<output', '<output contenteditable')],
    ['transformed pointer', explicit.replace('id="pointer"', 'id="pointer" transform="rotate(10)"')],
    ['repeated mark', explicit.replace('tick="1.5"', 'tick="-0.5"')],
    ['different units', legacy.replace('Pressure kPa', 'Pressure bar')],
    ['labels not aligned', legacy.replace('x="88"', 'x="20"')],
    ['not concentric', legacy.replace('cx="50"', 'cx="45"')],
    ['missing real mark', legacy.replace('M50 20 V24', '')],
    ['unrelated arc', legacy.replace('A30 30 0 0 1 80 50', 'A30 30 0 0 1 60 70')],
    ['multiple pointers', legacy.replace(needle, needle + needle.replace('id="pointer"', ''))],
  ])('preserves original geometry for %s', async (_, body) => {
    const page = await browser.newPage({ offline: true });
    try {
      const frame = await mount(page, body);
      expect(await tip(frame)).toEqual([50, 30]);
    } finally { await page.close(); }
  });
});
