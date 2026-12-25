/** Server-only, pre-authoring measurements; never measures generated slides to request repairs. */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { launchSlideBrowser } from './slide-browser';
import type { SlideTeachingRegion } from './slide-spatial-types';
import { SLIDE_RENDERER_STYLES } from '../../../../packages/@openmaic/renderer/src/styles';
import type { TextMeasure, TextMeasureInput, TextMeasureResult } from '../../../../packages/@openmaic/generation/src/text-layout-compiler';
import { measureBrowserTextInk } from '../../course-quality-review/browser-text-ink';
import { renderWhiteboardFormulaHtml } from '../whiteboard/formula';

export const SPATIAL_FONT = 'Noto Sans SC';
export const SPATIAL_PADDING = 10;
export const SPATIAL_LINE_HEIGHT = 1.5;
export interface SpatialMeasurement { width: number; height: number; representativeCharWidth: number }
export type SpatialMeasurementMode = 'browser-renderer-fonts-v1' | 'conservative-text-estimate-v1';
export type SpatialMeasureFn = ((region: SlideTeachingRegion, width: number, fontSize: number) => Promise<SpatialMeasurement>) & { measurementMode?: SpatialMeasurementMode };
export const SPATIAL_MEASUREMENT_UNAVAILABLE = 'SPATIAL_MEASUREMENT_UNAVAILABLE';
const MAX_BROWSER_ATTEMPTS = 2;
let browser: Browser | undefined;
let page: Page | undefined;
let queue: Promise<unknown> = Promise.resolve();
let idleTimer: ReturnType<typeof setTimeout> | undefined;
let warnedAboutFallback = false;
const cache = new Map<string, SpatialMeasurement>();
const authoredTextCache = new Map<string, TextMeasureResult>();
const pendingText = new Map<string, Promise<TextMeasureResult>>();
const whiteboardFormulaCache = new Map<string, { width: number; height: number }>();
const assets = new Map<string, { body: Buffer; contentType: string }>();

export class SpatialMeasurementUnavailableError extends Error {
  readonly code = SPATIAL_MEASUREMENT_UNAVAILABLE;
  readonly isRetryable = true;

  constructor(cause: unknown) {
    super('页面空间前置度量暂时不可用', { cause });
    this.name = 'SpatialMeasurementUnavailableError';
  }
}

export function isSpatialMeasurementUnavailableError(error: unknown): error is SpatialMeasurementUnavailableError {
  return Boolean(error && typeof error === 'object' && 'code' in error && error.code === SPATIAL_MEASUREMENT_UNAVAILABLE);
}

function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function assetCss(cssPath: string, prefix: string): Promise<string> {
  const css = await readFile(cssPath, 'utf8');
  // KaTeX uses `fonts/...`, whereas fontsource uses `./files/...`.
  // Resolve both local forms so measuring a formula loads the actual glyphs.
  const localUrl = /url\(['"]?((?!data:|https?:|\/)[^)'"\s]+)['"]?\)/g;
  const matches = [...css.matchAll(localUrl)];
  for (let i = 0; i < matches.length; i += 12) {
    await Promise.all(matches.slice(i, i + 12).map(async ([, file]) => {
      const name = `${prefix}/${path.basename(file)}`;
      if (!assets.has(name)) assets.set(name, { body: await readFile(path.resolve(path.dirname(cssPath), file)), contentType: 'font/woff2' });
    }));
  }
  return css.replace(localUrl, (_match, file: string) => `url('https://spatial.local/${prefix}/${path.basename(file)}')`);
}

async function getPage(): Promise<Page> {
  if (page && !page.isClosed() && browser?.isConnected()) return page;
  const [fontCss, katexCss] = await Promise.all([
    Promise.all([400, 700].map((weight) => assetCss(path.join(process.cwd(), `node_modules/@fontsource/noto-sans-sc/${weight}.css`), 'noto'))).then((styles) => styles.join('\n')),
    assetCss(path.join(process.cwd(), 'node_modules/katex/dist/katex.min.css'), 'katex'),
  ]);
  if (!browser?.isConnected()) browser = await launchSlideBrowser();
  page = await browser.newPage({ viewport: { width: 1000, height: 563 } });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const asset = url.hostname === 'spatial.local' ? assets.get(url.pathname.slice(1)) : undefined;
    if (asset) await route.fulfill({ ...asset, headers: { 'access-control-allow-origin': '*' } });
    else await route.abort();
  });
  await page.setContent(`<!doctype html><meta charset="utf-8"><style>${fontCss}\n${katexCss}\n${SLIDE_RENDERER_STYLES}\nbody{margin:0;background:white}:is(#measure,.authored-measure){position:absolute;box-sizing:border-box;padding:10px;font-family:'Noto Sans SC';line-height:1.5;overflow-wrap:break-word;--paragraphSpace:5px}table{width:100%;border-collapse:collapse;table-layout:fixed}td{border:1px solid #888;padding:6px;line-height:1}</style><div id="measure" class="slide-renderer-prose"></div>`);
  // A successful fonts.check also permits fallback fonts when the family
  // was never registered. Require real decoded faces before paying for work.
  await page.evaluate(async () => {
    await Promise.all(['400 20px "Noto Sans SC"', '700 20px "Noto Sans SC"', '20px KaTeX_Main'].map(async face => {
      const faces = await document.fonts.load(face, face.includes('KaTeX') ? 'x' : '课程A');
      if (!faces.length || faces.some(font => font.status !== 'loaded')) throw new Error(`Missing slide font: ${face}`);
    }));
  });
  return page;
}

async function resetBrowser(): Promise<void> {
  const closing = browser;
  browser = undefined;
  page = undefined;
  await closing?.close().catch(() => {});
}

function serialized<T>(work: (page: Page) => Promise<T>): Promise<T> {
  const run = queue.catch(() => {}).then(async () => {
    if (idleTimer) clearTimeout(idleTimer);
    let lastError: unknown;
    try {
      for (let attempt = 0; attempt < MAX_BROWSER_ATTEMPTS; attempt += 1) {
        try { return await work(await getPage()); }
        catch (error) {
          lastError = error;
          await resetBrowser();
          if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') break;
        }
      }
      throw new SpatialMeasurementUnavailableError(lastError);
    }
    finally {
      idleTimer = setTimeout(() => {
        const closing = browser;
        browser = undefined;
        page = undefined;
        void closing?.close();
      }, 30_000);
      idleTimer.unref?.();
    }
  });
  queue = run;
  return run;
}

/** Check the same browser, local font files and page used by the compiler.
 * This bypasses result caches, but shares a healthy browser with layout. */
export function preflightSlideMeasurement(): Promise<void> {
  return serialized(async () => {});
}

/** Natural native whiteboard formula size at the shared 28px KaTeX setting.
 * No padding or fixed-width scale is included. Browser/font failures propagate
 * as measurement failures, rather than masquerading as a feasible formula. */
export async function measureWhiteboardFormula(latex: string): Promise<{ width: number; height: number }> {
  const cached = whiteboardFormulaCache.get(latex);
  if (cached) return { ...cached };
  const html = renderWhiteboardFormulaHtml(latex);
  const measured = await serialized((target) => target.evaluate(async (html) => {
    const node = document.createElement('div');
    node.style.cssText = 'position:absolute;left:0;top:0;display:inline-block;font-size:16px;line-height:normal;white-space:nowrap;flex-shrink:0';
    node.innerHTML = html;
    document.body.append(node);
    try {
      for (const display of node.querySelectorAll<HTMLElement>('.katex-display')) {
        display.style.setProperty('margin', '0', 'important');
      }
      const faces = new Set<string>();
      for (const element of [node, ...node.querySelectorAll<HTMLElement>('*')]) {
        const style = getComputedStyle(element);
        faces.add(`${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`);
      }
      await Promise.all([...faces].map((face) => document.fonts.load(face, node.textContent || 'x')));
      await document.fonts.ready;
      const rect = node.getBoundingClientRect();
      const size = {
        width: Math.ceil(Math.max(rect.width, node.scrollWidth)),
        height: Math.ceil(Math.max(rect.height, node.scrollHeight)),
      };
      if (!Number.isFinite(size.width) || !Number.isFinite(size.height) || size.width <= 0 || size.height <= 0) {
        throw new Error('Whiteboard formula has no measurable native geometry');
      }
      return size;
    } finally {
      node.remove();
    }
  }, html));
  if (whiteboardFormulaCache.size >= 512) whiteboardFormulaCache.delete(whiteboardFormulaCache.keys().next().value!);
  whiteboardFormulaCache.set(latex, measured);
  return { ...measured };
}

function visibleText(region: SlideTeachingRegion): string {
  if (region.kind !== 'richtext') return region.content;
  return region.content
    .replace(/<\s*br\s*\/?\s*>/gi, '\n')
    .replace(/<\/(?:p|li|div|h[1-6])\s*>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>');
}

function textUnits(text: string): number {
  return [...text].reduce((sum, character) => sum + (/^[\x00-\xff]$/.test(character) ? 0.55 : 1), 0);
}

/** Conservative fallback that keeps course generation available when Chromium is unhealthy. */
export const measureSlideRegionConservatively: SpatialMeasureFn = async (region, width, fontSize) => {
  const innerWidth = Math.max(fontSize, width - 2 * SPATIAL_PADDING);
  const unitsPerLine = Math.max(1, innerWidth / fontSize);
  if (region.kind === 'table') {
    const rows = region.tableCells?.length ? region.tableCells : [[region.content]];
    const lineCount = rows.reduce((total, row) => {
      const columns = Math.max(1, row.length);
      const cellUnitsPerLine = Math.max(1, (innerWidth / columns - 12) / fontSize);
      return total + Math.max(1, ...row.map((cell) => Math.ceil(textUnits(cell) / cellUnitsPerLine)));
    }, 0);
    return { width, height: 2 + lineCount * fontSize + rows.length * 12, representativeCharWidth: fontSize };
  }
  const paragraphs = visibleText(region).split(/\r?\n/);
  const lineCount = paragraphs.reduce((total, paragraph) => total + Math.max(1, Math.ceil(textUnits(paragraph) / unitsPerLine)), 0);
  return {
    width,
    height: 2 * SPATIAL_PADDING + lineCount * fontSize * SPATIAL_LINE_HEIGHT + Math.max(0, paragraphs.length - 1) * 5,
    representativeCharWidth: fontSize,
  };
};
measureSlideRegionConservatively.measurementMode = 'conservative-text-estimate-v1';

/** Same browser fonts and box model for plain text, rich text, formulae and tables. */
export const measureSlideRegion: SpatialMeasureFn = async (region, width, fontSize) => {
  const key = JSON.stringify([region.kind, region.content, region.tableCells, width, fontSize]);
  const cached = cache.get(key);
  if (cached) return cached;
  let formulaHtml = '';
  if (region.kind === 'formula') {
    const katex = await import('katex');
    formulaHtml = katex.default.renderToString(region.content, { displayMode: true, throwOnError: true, trust: false, maxExpand: 1000 });
  }
  let result: SpatialMeasurement;
  try {
    result = await serialized(async (target) => target.evaluate(async ({ region, width, fontSize, formulaHtml }) => {
    const node = document.getElementById('measure')!;
    node.className = 'slide-renderer-prose';
    node.style.cssText = '';
    node.style.width = `${width}px`;
    node.style.fontSize = `${fontSize}px`;
    node.replaceChildren();
    if (region.kind === 'formula') node.innerHTML = formulaHtml;
    else if (region.kind === 'table') {
      const table = document.createElement('table');
      for (const row of region.tableCells ?? [[region.content]]) {
        const tr = table.insertRow();
        for (const text of row) tr.insertCell().textContent = text;
      }
      node.append(table);
    } else if (region.kind === 'richtext') {
      // Keep only renderer-supported text markup; planner HTML cannot load resources or execute code.
      const parsed = new DOMParser().parseFromString(region.content, 'text/html');
      const allowed = new Set(['P', 'BR', 'B', 'STRONG', 'I', 'EM', 'SUB', 'SUP', 'UL', 'OL', 'LI', 'SPAN']);
      for (const el of [...parsed.body.querySelectorAll('*')].reverse()) {
        if (!allowed.has(el.tagName)) el.replaceWith(document.createTextNode(el.textContent ?? ''));
        else for (const attr of [...el.attributes]) el.removeAttribute(attr.name);
      }
      node.innerHTML = parsed.body.innerHTML;
    } else {
      for (const text of region.content.split('\n')) {
        const p = document.createElement('p');
        p.textContent = text || '\u00a0';
        node.append(p);
      }
    }
    await document.fonts.load(`${fontSize}px "Noto Sans SC"`, node.textContent || '教学');
    await document.fonts.ready;
    if (!document.fonts.check(`${fontSize}px "Noto Sans SC"`, node.textContent || '教学')) throw new Error('Slide font did not load');
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d')!;
    context.font = `${fontSize}px "Noto Sans SC"`;
    const rect = node.getBoundingClientRect();
    return { width: Math.max(rect.width, node.scrollWidth), height: Math.max(rect.height, node.scrollHeight), representativeCharWidth: context.measureText('教').width };
    }, { region, width, fontSize, formulaHtml }));
  } catch (error) {
    if (!isSpatialMeasurementUnavailableError(error)) throw error;
    measureSlideRegion.measurementMode = 'conservative-text-estimate-v1';
    if (!warnedAboutFallback) {
      warnedAboutFallback = true;
      console.warn(`[SpatialMeasurement] Browser measurement unavailable after ${MAX_BROWSER_ATTEMPTS} attempts; using conservative estimates: ${errorDetail(error.cause)}`);
    }
    result = await measureSlideRegionConservatively(region, width, fontSize);
  }
  if (cache.size >= 512) cache.delete(cache.keys().next().value!);
  cache.set(key, result);
  return result;
};
measureSlideRegion.measurementMode = 'browser-renderer-fonts-v1';

/** Independent boxes share a browser round trip and font-load barrier. The
 * outer browser queue still exclusively owns the page through ink inspection. */
async function measureAuthoredTextBatch(target: Page, inputs: TextMeasureInput[]): Promise<TextMeasureResult[]> {
  const layouts = await target.evaluate(async (specs) => {
    document.querySelectorAll('.authored-measure').forEach(node => node.remove());
    const boxes = specs.map((spec, index) => {
      const node = document.createElement('div');
      node.id = 'authored-measure-' + index;
      node.className = spec.tableCell && spec.tableLayoutVersion !== 'measured-native-table-v1'
        ? 'authored-measure slide-renderer-prose slide-renderer-cell-text' : 'authored-measure slide-renderer-prose';
      node.style.width = `${spec.width}px`;
      node.style.fontSize = `${spec.fontSize}px`;
      node.style.fontWeight = String(spec.fontWeight);
      node.style.fontFamily = spec.fontFamily;
      node.style.padding = spec.paddingCss ?? `${spec.padding}px`;
      node.style.lineHeight = String(spec.lineHeight);
      node.style.textAlign = spec.align;
      node.style.setProperty('--paragraphSpace', `${spec.paragraphSpace}px`);
      const parsed = new DOMParser().parseFromString(spec.html, 'text/html');
      const allowed = new Set(['P', 'BR', 'B', 'STRONG', 'I', 'EM', 'SPAN', 'U', 'SUB', 'SUP', 'UL', 'OL', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'PRE', 'CODE']);
      const typography = new Set(['font-size', 'font-weight', 'font-family', 'font-style', 'color', 'text-align', 'line-height', 'text-decoration', 'letter-spacing', 'white-space']);
      for (const element of [...parsed.body.querySelectorAll('*')].reverse()) {
        if (!allowed.has(element.tagName)) element.replaceWith(document.createTextNode(element.textContent ?? ''));
        else {
          const style = (element as HTMLElement).style;
          const retained = spec.preserveRichText ? [...typography].filter((property) => Boolean(style.getPropertyValue(property)))
            .map((property) => [property, style.getPropertyValue(property)] as const)
            .filter(([, value]) => !/url\s*\(|expression\s*\(|@import/i.test(value)) : [];
          for (const attribute of [...element.attributes]) element.removeAttribute(attribute.name);
          for (const [property, value] of retained) style.setProperty(property, value);
        }
      }
      node.innerHTML = parsed.body.innerHTML;
      document.body.appendChild(node);
      return node;
    });
    await Promise.all(specs.flatMap(spec => [400, 700].map(weight => {
      const face = `${weight} ${spec.fontSize}px "Noto Sans SC"`;
      const text = spec.text || '教学';
      return document.fonts.check(face, text) ? undefined : document.fonts.load(face, text);
    })));
    await document.fonts.ready;
    return boxes.map((node, index) => {
      const spec = specs[index]!;
      if (!document.fonts.check(`${spec.fontWeight} ${spec.fontSize}px "Noto Sans SC"`, spec.text || '教学')) throw new Error('Slide authoring font did not load');

      const natural = node.cloneNode(true) as HTMLElement;
      natural.style.width = 'max-content';
      natural.style.whiteSpace = 'nowrap';
      natural.style.position = 'absolute';
      natural.style.left = '-10000px';
      document.body.appendChild(natural);
      const naturalStyle = getComputedStyle(natural);
      const naturalWidth = Math.max(0, natural.getBoundingClientRect().width - parseFloat(naturalStyle.paddingLeft) - parseFloat(naturalStyle.paddingRight));
      natural.remove();

      const rows: Array<{ top: number; bottom: number; text: string }> = [];
      const box = node.getBoundingClientRect();
      let inkBottom = 0;
      let inkRight = 0;
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const textNode = walker.currentNode;
        const value = textNode.textContent ?? '';
        for (let index = 0; index < value.length; index += 1) {
          // A preserved newline's Range can span both adjacent line boxes.
          // Only visible glyphs determine row grouping and ink bounds.
          if (value[index] === '\n' || value[index] === '\r') continue;
          const range = document.createRange();
          range.setStart(textNode, index);
          range.setEnd(textNode, index + 1);
          const rect = range.getClientRects()[0];
          if (!rect) continue;
          inkBottom = Math.max(inkBottom, rect.bottom - box.top);
          inkRight = Math.max(inkRight, rect.right - box.left);
          // Mixed-size spans share a baseline but have different top coordinates.
          // Group overlapping glyph boxes, rather than reporting each font size as a new line.
          const row = rows.find((line) => Math.min(line.bottom, rect.bottom) - Math.max(line.top, rect.top)
            >= Math.min(line.bottom - line.top, rect.height) * 0.5);
          if (row) {
            row.top = Math.min(row.top, rect.top);
            row.bottom = Math.max(row.bottom, rect.bottom);
            row.text += value[index];
          } else rows.push({ top: rect.top, bottom: rect.bottom, text: value[index] });
        }
      }
      const lines = rows.sort((a, b) => a.top - b.top).map((row) => row.text.trim()).filter(Boolean);
      return { origin: { x: box.x, y: box.y }, naturalWidth, height: Math.ceil(box.height), lines, inkBottom, inkRight };
    });
  }, inputs);
  return Promise.all(layouts.map(async ({ origin, ...layout }, index) => {
    if (!inputs[index]!.preserveRichText) return layout;
    const glyphs = await target.evaluate(measureBrowserTextInk, { selector: '#authored-measure-' + index });
    if (!glyphs.exact) return layout;
    const inkRects = glyphs.rects.map((rect) => ({ ...rect, left: rect.left - origin.x, top: rect.top - origin.y }));
    return { ...layout, inkRects,
      inkBottom: Math.max(0, ...inkRects.map((rect) => rect.top + rect.height)),
      inkRight: Math.max(0, ...inkRects.map((rect) => rect.left + rect.width)) };
  }));
}

type TextMeasurementRequest = {
  input: TextMeasureInput;
  resolve: (result: TextMeasureResult) => void;
  reject: (error: unknown) => void;
};
const textQueue: TextMeasurementRequest[] = [];
let flushScheduled = false;

function flushTextQueue() {
  flushScheduled = false;
  const batch = textQueue.splice(0, 32);
  void serialized(target => measureAuthoredTextBatch(target, batch.map(item => item.input)))
    .then(results => batch.forEach((item, i) => item.resolve(results[i]!)),
      error => batch.forEach(item => item.reject(error)));
  if (textQueue.length) scheduleTextFlush();
}

function scheduleTextFlush() {
  if (flushScheduled) return;
  flushScheduled = true;
  queueMicrotask(flushTextQueue);
}

export const measureAuthoredSlideText: TextMeasure = (input) => {
  const key = JSON.stringify(input);
  const cached = authoredTextCache.get(key);
  if (cached) return Promise.resolve(cached);
  const pending = pendingText.get(key);
  if (pending) return pending;
  const result = new Promise<TextMeasureResult>((resolve, reject) => {
    textQueue.push({ input, resolve, reject });
    scheduleTextFlush();
  }).then(measured => {
    // Rich native text may include a rectangle per glyph.
    if (authoredTextCache.size >= 8192) authoredTextCache.delete(authoredTextCache.keys().next().value!);
    authoredTextCache.set(key, measured);
    return measured;
  }).finally(() => pendingText.delete(key));
  pendingText.set(key, result);
  return result;
};

/** Programmatic schematic, not model-generated artwork. */
export async function renderSpatialSketchSvg(svg: string): Promise<string> {
  return serialized(async (target) => {
    await target.evaluate((svg) => {
      document.getElementById('sketch')?.remove();
      const holder = document.createElement('div');
      holder.id = 'sketch';
      holder.style.cssText = 'position:absolute;left:0;top:0;width:1000px;height:563px;background:white;z-index:10';
      holder.innerHTML = svg;
      document.body.append(holder);
    }, svg);
    const png = await target.locator('#sketch').screenshot({ type: 'png' });
    await target.locator('#sketch').evaluate((el) => el.remove());
    return `data:image/png;base64,${png.toString('base64')}`;
  });
}

export async function closeSpatialMeasurementBrowser(): Promise<void> {
  await Promise.allSettled(pendingText.values());
  await queue.catch(() => {});
  if (idleTimer) clearTimeout(idleTimer);
  await resetBrowser();
}
