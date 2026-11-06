// @vitest-environment node

import { expect, it, vi } from 'vitest';
import sharp from 'sharp';
import JSZip from 'jszip';
import { launchSlideBrowser } from '../generation/slide-browser';
import { auditTeachingAnimationInBrowser, closeTeachingAnimationAuditBrowser, teachingAnimationAuditFramePlan, teachingAnimationAuditUrl } from './browser-audit';
import { TEACHING_ANIMATION_AUDIT_RENDERER_VERSION } from './layout-receipt';
import type { TeachingAnimationResource } from './types';
import type { Scene } from '../types/stage';
import type { SceneOutline } from '../types/generation';

/** Explicit opt-in: needs a live loopback page built from this source. No
 * provider calls or classroom data. Default unit runs report it as skipped. */
it.runIf(process.env.OPENPBL_ANIMATION_BROWSER_AUDIT_TEST === 'true')('loads and paints KaTeX relation and real-set glyphs on an isolated audit page without visiting PPT', async () => {
  const resource: TeachingAnimationResource = { kind: 'teaching-animation', version: 2, actionPolicy: 'authored-v1',
    id: 'isolated-katex-fonts', title: '公式字体', question: '关系符号是否完整显示？', rationale: '检查实际公式字体与字形',
    visualIdea: '独立显示关系式与实数集', sourceBasis: ['合成回归输入'], manuscriptFingerprint: 'synthetic-only',
    width: 1280, height: 720, layers: [],
    scene: { html: '<section><div data-node="neq" data-math="x \\neq 0"></div><div data-node="notin" data-math="x \\notin A"></div><div data-node="real" data-math="x \\in \\mathbb{R}"></div></section>',
      css: 'section{display:grid;gap:32px;font-size:36px}' },
    beats: [{ id: 'symbols', goal: '显示公式', explanation: '每个关系符号与实数集均使用完整数学字体', durationMs: 1000,
      speechId: 's', speechAnchor: { quote: '公式' }, poses: [], states: [{ nodeId: 'neq' }, { nodeId: 'notin' }, { nodeId: 'real' }] }],
    exit: { speechId: 's', speechAnchor: { quote: '返回' } } };
  const browser = await launchSlideBrowser();
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  try {
    const page = await context.newPage();
    // A fresh context has no font registration inherited from a PPT route.
    await page.goto(teachingAnimationAuditUrl(), { waitUntil: 'networkidle', timeout: 30_000 });
    await page.waitForFunction(() => typeof window.__openPblAuditTeachingAnimation === 'function');
    const audit = await page.evaluate(async input => window.__openPblAuditTeachingAnimation!(input), {
      resource, width: 1162, height: 714, beatIndex: 0, progress: 1,
    });
    expect(audit.error).toBeUndefined();
    expect(audit.issues).toEqual([]);
    expect(audit.visibleNodeIds.toSorted()).toEqual(['neq', 'notin', 'real']);
    const rendered = await page.evaluate(() => {
      const root = document.querySelector('[data-animation-html-host]')?.shadowRoot;
      return {
        fonts: [...document.fonts].filter(font => font.status === 'loaded').map(font => font.family.replace(/["']/g, '')),
        formulas: ['neq', 'notin', 'real'].map(id => {
          const formula = root?.querySelector(`[data-node="${id}"]`);
          const bounds = formula?.querySelector('.katex-html')?.getBoundingClientRect();
          return { id, error: Boolean(formula?.hasAttribute('data-animation-formula-error') || formula?.querySelector('.katex-error')),
            width: bounds?.width ?? 0, height: bounds?.height ?? 0 };
        }),
      };
    });
    expect(rendered.fonts).toEqual(expect.arrayContaining(['KaTeX_Main', 'KaTeX_AMS']));
    for (const formula of rendered.formulas) {
      expect(formula.error, formula.id).toBe(false);
      expect(formula.width, formula.id).toBeGreaterThan(0);
      expect(formula.height, formula.id).toBeGreaterThan(0);
    }
    // Computed font-family and nonempty DOM alone also pass with fallback
    // tofu. Chromium's rendered-glyph evidence must name the actual font.
    const cdp = await context.newCDPSession(page);
    await cdp.send('DOM.enable');
    await cdp.send('CSS.enable');
    await cdp.send('DOM.getDocument', { depth: -1, pierce: true });
    const probes = [
      { id: 'neq', glyph: '\uE020', family: 'KaTeX_Main' },
      { id: 'notin', glyph: '/', family: 'KaTeX_Main' },
      { id: 'notin', glyph: '∈', family: 'KaTeX_Main' },
      { id: 'real', glyph: 'R', family: 'KaTeX_AMS' },
    ];
    for (const { id, glyph, family } of probes) {
      const { result } = await cdp.send('Runtime.evaluate', { expression: `(() => {
        const root = document.querySelector('[data-animation-html-host]').shadowRoot;
        return [...root.querySelectorAll('[data-node="${id}"] .katex-html span')]
          .find(node => node.childElementCount === 0 && node.textContent === ${JSON.stringify(glyph)});
      })()` });
      expect(result.objectId, `${id}: ${glyph} glyph element`).toBeDefined();
      const { nodeId } = await cdp.send('DOM.requestNode', { objectId: result.objectId! });
      const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId });
      const painted = fonts.filter(font => font.glyphCount > 0);
      expect(painted.length, `${id}: ${glyph} rendered glyphs`).toBeGreaterThan(0);
      expect(painted.every(font => font.isCustomFont && (font.familyName === family || font.postScriptName.startsWith(family))),
        `${id}: ${glyph}: ${JSON.stringify(painted)}`).toBe(true);
    }
    await cdp.detach();
  } finally { await context.close(); await browser.close(); }
}, 60_000);

it.runIf(process.env.OPENPBL_ANIMATION_BROWSER_AUDIT_TEST === 'true')('measures the same formula, code, copying and drawn SVG frames before and after display settling', async () => {
  const resource: TeachingAnimationResource = { kind: 'teaching-animation', version: 2, actionPolicy: 'authored-v1', id: 'frame-equivalence',
    title: '关系推导', question: '实际值如何变化？', rationale: '保留原值并逐步展示关系', visualIdea: '比较真实对象', sourceBasis: ['合成回归输入'],
    manuscriptFingerprint: 'synthetic-only', width: 1280, height: 720, layers: [],
    scene: { html: '<section class="layout"><p data-node="source">实际值 2</p><p data-node="copy">实际值 2</p><svg viewBox="0 0 300 100" role="img" aria-label="关系"><path id="trajectory" data-node="path" d="M20 30 L100 30 L150 70" fill="none" stroke="#243446" stroke-width="4"/><circle data-node="dot" cx="20" cy="30" r="7" fill="#c88a25"/></svg><div data-node="formula" data-math="x^2+1=5"></div><pre data-node="code"><code>while (t &lt; 20) { heat(); t++; }</code></pre></section>',
      css: '.layout{display:grid;grid-template-columns:1fr 1fr;gap:32px}p{font-size:32px}svg{width:300px;height:100px}' },
    beats: [
      { id: 'given', goal: '给定', explanation: '实际依据', durationMs: 1000, speechId: 's', speechAnchor: { quote: '原值' }, poses: [],
        states: [{ nodeId: 'source' }, { nodeId: 'path' }], actions: [
          { nodeId: 'source', effect: 'appear', reason: '展示条件', at: 0, durationMs: 0 },
          { nodeId: 'path', effect: 'draw', reason: '画出关系', at: 0, durationMs: 1000 }] },
      { id: 'compare', goal: '比较', explanation: '保留原值并复制', durationMs: 1000, speechId: 's', speechAnchor: { quote: '比较' }, poses: [],
        states: [{ nodeId: 'source' }, { nodeId: 'copy', fromNodeId: 'source' }, { nodeId: 'path' }, { nodeId: 'formula' }], actions: [
          { nodeId: 'copy', effect: 'move', fromNodeId: 'source', reason: '保留条件', at: 0, durationMs: 1000 },
          { nodeId: 'formula', effect: 'appear', reason: '展示推导', at: 0, durationMs: 0 }] },
      { id: 'trace', goal: '追踪', explanation: '沿实际关系移动', durationMs: 1000, speechId: 's', speechAnchor: { quote: '沿线' }, poses: [],
        states: [{ nodeId: 'source' }, { nodeId: 'copy' }, { nodeId: 'path' }, { nodeId: 'formula' }, { nodeId: 'code' }, { nodeId: 'dot', trace: { pathId: 'trajectory' } }],
        actions: [{ nodeId: 'dot', effect: 'trace', pathId: 'trajectory', reason: '沿关系移动', at: 0, durationMs: 1000, from: 0, to: 1 }] },
    ], exit: { speechId: 's', speechAnchor: { quote: '返回' } } };
  const browser = await launchSlideBrowser();
  try {
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    await page.goto(teachingAnimationAuditUrl(), { waitUntil: 'networkidle', timeout: 30_000 });
    await page.waitForFunction(() => typeof window.__openPblAuditTeachingAnimationBatch === 'function');
    const frames = teachingAnimationAuditFramePlan(resource);
    await page.evaluate(async (input) => window.__openPblAuditTeachingAnimation!(input), { resource, ...frames[0] });
    const batch = await page.evaluate(async (input) => window.__openPblAuditTeachingAnimationBatch!(input), { resource, frames });
    expect(batch.complete).toBe(true); expect(batch.frames).toHaveLength(frames.length);
    expect(new Set(frames.map((frame) => `${frame.width}×${frame.height}`)).size).toBe(3);
    for (const [index, cursor] of frames.entries()) {
      const settled = await page.evaluate(async (input) => {
        await window.__openPblAuditTeachingAnimation!(input);
        await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))));
        return await window.__openPblAuditTeachingAnimation!(input);
      }, { resource, ...cursor });
      expect(batch.frames[index], `frame ${index}: ${JSON.stringify(cursor)}`).toEqual(settled);
      expect(batch.frames[index].layoutMeasurement).toBe('player-receipt');
      // Partially drawn ink can legitimately have partial sample coverage;
      // preserve that same evidence instead of declaring each frame passed.
      expect(['checked', 'partial']).toContain(batch.frames[index].svgPaint?.status);
    }
  } finally { await browser.close(); }
}, 60_000);

it.runIf(process.env.OPENPBL_ANIMATION_BROWSER_AUDIT_TEST === 'true')('exports the actual completed animation image with hidden history and the traced final position preserved', async () => {
  const resource: TeachingAnimationResource = { kind: 'teaching-animation', version: 2, actionPolicy: 'authored-v1',
    id: 'poster-final-state', title: '关系终点', question: '终点在哪里？', rationale: '保留真实最终状态',
    visualIdea: '终点与已隐藏的条件分开', sourceBasis: ['合成回归输入'], manuscriptFingerprint: 'synthetic-only',
    width: 1280, height: 720, layers: [],
    scene: { html: '<section><svg viewBox="0 0 200 100" role="img" aria-label="路线"><rect data-node="history" x="0" y="0" width="60" height="90" fill="#ef4444"/><path id="route" data-node="route" d="M25 50 L175 50" fill="none" stroke="#64748b" stroke-width="3"/><circle data-node="result" cx="25" cy="50" r="10" fill="#2563eb"/></svg><p data-node="conclusion">结论 x=2</p></section>',
      css: 'section{display:grid;gap:24px}svg{width:400px;height:200px}p{font-size:32px}' },
    beats: [
      { id: 'initial', goal: '条件', explanation: '暂时显示红色历史', durationMs: 1000, speechId: 's', speechAnchor: { quote: '条件' }, poses: [],
        states: [{ nodeId: 'history' }, { nodeId: 'route' }] },
      { id: 'final', goal: '终点', explanation: '隐藏历史，圆点移动到终点', durationMs: 1000, speechId: 's', speechAnchor: { quote: '终点' }, poses: [],
        states: [{ nodeId: 'history', visible: false }, { nodeId: 'route' }, { nodeId: 'result' }, { nodeId: 'conclusion' }],
        actions: [{ nodeId: 'result', effect: 'trace', pathId: 'route', from: 0, to: 1, at: 0, durationMs: 1000, reason: '显示路线终点' }] },
    ], exit: { speechId: 's', speechAnchor: { quote: '结束' } } };
  const [{ createTeachingAnimationPosterSlide }, { renderPlaybackSlide, closePlaybackSlideBrowser }, transport] = await Promise.all([
    import('../server/animation-slide-poster'), import('../export/render-playback-slide'), import('../export/playback-slide-image'),
  ]);
  const render = vi.spyOn(transport, 'renderPlaybackSlideImage').mockImplementation(async (scene) =>
    `data:image/png;base64,${(await renderPlaybackSlide(scene)).toString('base64')}`);
  try {
    const content = await createTeachingAnimationPosterSlide({ resources: [resource], outline: {
      id: 'poster-page', type: 'slide', title: '关系终点', description: '完整教学动画', keyPoints: ['终点'],
      estimatedDuration: 60, order: 0,
    } as SceneOutline });
    const image = content.elements[0]; if (image.type !== 'image') throw new Error('Final image missing');
    const png = Buffer.from(image.src.slice('data:image/png;base64,'.length), 'base64');
    const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    let red = 0; let blue = 0; let blueX = 0;
    for (let index = 0; index < data.length; index += info.channels) {
      if (data[index] > 180 && data[index + 1] < 110 && data[index + 2] < 110) red++;
      if (data[index] < 80 && data[index + 1] < 150 && data[index + 2] > 180) { blue++; blueX += index / info.channels % info.width; }
    }
    expect(red).toBe(0); expect(blue).toBeGreaterThan(500); expect(blueX / blue).toBeGreaterThan(300);
    expect(info).toMatchObject({ width: 1280, height: 720 });
    const scene = { id: 'poster-page', stageId: 'synthetic-only', type: 'slide', title: '关系终点', order: 0, createdAt: 1, updatedAt: 1,
      actions: [{ id: 's', type: 'speech', text: '条件变化后得到终点，结论 x=2。' }], teachingAnimations: [resource],
      content: { type: 'slide', canvas: { id: 'poster-canvas', viewportSize: 1000, viewportRatio: 0.5625,
        theme: { backgroundColor: '#fff', themeColors: [], fontColor: '#243446', fontName: 'Noto Sans SC' }, elements: content.elements } },
    } as Scene;
    const { buildImagePptxBlob } = await import('../export/image-pptx');
    const zip = await JSZip.loadAsync(await (await buildImagePptxBlob([scene])).arrayBuffer());
    expect(Object.keys(zip.files).filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))).toEqual(['ppt/slides/slide1.xml']);
    expect(await zip.file('ppt/slides/slide1.xml')!.async('string')).toContain('<p:pic>');
    const embedded = Object.keys(zip.files).find((name) => /^ppt\/media\/.*\.png$/.test(name));
    expect(embedded).toBeDefined();
    const exported = await zip.file(embedded!)!.async('nodebuffer');
    expect(await sharp(exported).metadata()).toMatchObject({ width: 2000, height: 1125 });
    expect(await zip.file('ppt/notesSlides/notesSlide1.xml')!.async('string')).toContain('结论 x=2');
  } finally {
    render.mockRestore(); await closePlaybackSlideBrowser(); await closeTeachingAnimationAuditBrowser();
  }
}, 60_000);

it.runIf(process.env.OPENPBL_ANIMATION_BROWSER_AUDIT_TEST === 'true')('fully audits passive owned formulas, including hidden phases, TeX failures and the child formula glyph box', async () => {
  const resource: TeachingAnimationResource = { kind: 'teaching-animation', version: 2, actionPolicy: 'authored-v1', id: 'owned-formula-regression',
    title: '公式继承显示', question: '何时显示推导？', rationale: '沿用已有受控父节点', visualIdea: '保留原身份与时序', sourceBasis: ['合成回归输入'],
    manuscriptFingerprint: 'synthetic-only', width: 1280, height: 720, layers: [],
    scene: { html: '<section><p data-node="given">先保留条件</p><div data-node="operation"><span data-math="x^2+1=5"></span></div></section>',
      css: 'section{font-size:32px;display:grid;gap:24px}' },
    beats: [
      { id: 'before', goal: '保留条件', explanation: '尚未展示公式', durationMs: 1000, speechId: 's', speechAnchor: { quote: '条件' }, poses: [], states: [{ nodeId: 'given' }] },
      { id: 'after', goal: '显示公式', explanation: '在既有节点出现时显示完整公式', durationMs: 1000, speechId: 's', speechAnchor: { quote: '公式' }, poses: [], states: [{ nodeId: 'given' }, { nodeId: 'operation' }] },
    ], exit: { speechId: 's', speechAnchor: { quote: '返回' } } };
  try {
    const complete = await auditTeachingAnimationInBrowser(resource);
    expect(complete).toMatchObject({ status: 'checked', issues: [], receipt: { complete: true, rendererVersion: TEACHING_ANIMATION_AUDIT_RENDERER_VERSION } });
    const invalid = structuredClone(resource); invalid.id += '-invalid';
    invalid.scene!.html = invalid.scene!.html.replace('x^2+1=5', '\\thisCommandDoesNotExist{1}');
    const failed = await auditTeachingAnimationInBrowser(invalid);
    expect(failed).toMatchObject({ status: 'checked', receipt: { complete: true, rendererVersion: TEACHING_ANIMATION_AUDIT_RENDERER_VERSION } });
    expect(failed.issues.some(issue => issue.includes('operation（子公式1）') && issue.includes('无法排版'))).toBe(true);
    const narrow = structuredClone(resource); narrow.id += '-narrow';
    narrow.scene!.html = narrow.scene!.html.replace('<span data-math="x^2+1=5">', '<span class="narrow" data-math="\\frac{123456789}{123456789}">');
    narrow.scene!.css += '.narrow{display:block;width:24px}';
    const overflow = await auditTeachingAnimationInBrowser(narrow);
    expect(overflow).toMatchObject({ status: 'checked', receipt: { complete: true, rendererVersion: TEACHING_ANIMATION_AUDIT_RENDERER_VERSION } });
    expect(overflow.issues.some(issue => issue.includes('operation（子公式1）') && issue.includes('超出自身排版区域'))).toBe(true);
    expect([complete, failed, overflow].every(result => result.framesChecked === teachingAnimationAuditFramePlan(resource).length)).toBe(true);
  } finally { await closeTeachingAnimationAuditBrowser(); }
}, 60_000);
