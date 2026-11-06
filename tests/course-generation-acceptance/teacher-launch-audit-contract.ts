import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
type FileReceipt = { path: string; sha256: string };
export async function fingerprintAuditContract(input: {
  browserFiles: string[]; fontFiles: string[]; compilerFiles: string[]; browserIdentity: unknown;
}) {
  const receipts = async (files: string[]): Promise<FileReceipt[]> => {
    const ordered = [...new Set(files)].sort(), result: FileReceipt[] = []; let next = 0;
    await Promise.all(Array.from({ length: Math.min(16, ordered.length) }, async () => {
      while (next < ordered.length) { const index = next++, file = ordered[index]!;
        result[index] = { path: file, sha256: createHash('sha256').update(await fs.readFile(file)).digest('hex') };
      }
    }));
    return result;
  };
  const [browserFiles, fontFiles, compilerFiles] = await Promise.all([receipts(input.browserFiles), receipts(input.fontFiles), receipts(input.compilerFiles)]);
  const browser = { files: browserFiles, fonts: fontFiles, runtime: input.browserIdentity };
  return { schemaVersion: 1, browser: { ...browser, fingerprint: digest(browser) }, compiler: { files: compilerFiles, fingerprint: digest(compilerFiles) } };
}

/** Rechecking an already compiled picture depends on its actual paint inputs,
 * not a later compiler or narration/quality metadata change. */
export function renderedAuditInputFingerprint(result: { scenes: ReadonlyArray<{
  id: string; outlineId?: string; content: unknown; teachingAnimations?: unknown[];
}> }) {
  return digest(result.scenes.map(scene => ({ id: scene.id, outlineId: scene.outlineId,
    slide: (scene.content as { type?: string })?.type === 'slide' ? scene.content : undefined,
    animations: scene.teachingAnimations ?? [],
  })));
}

async function filesUnder(directory: string, predicate: (file: string) => boolean): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await filesUnder(file, predicate));
    else if (predicate(file)) files.push(file);
  }
  return files;
}

/** Complete durable provenance for a real browser re-audit. Fonts include
 * pinned web assets plus the current fallback-font catalogue. If the catalogue
 * cannot be identified, a nonce prevents unsafe cross-invocation cache reuse. */
export async function teacherLaunchAuditContract() {
  const root = process.cwd();
  const source = (file: string) => path.join(root, file);
  const browserFiles = [
    'src/app/globals.css', 'src/app/layout.tsx',
    'src/app/internal/slide-layout-audit/layout-audit-client.tsx',
    'src/app/internal/teaching-animation-audit/teaching-animation-audit-client.tsx',
    'src/lib/openmaic/generation/slide-layout-audit.ts', 'src/lib/openmaic/generation/slide-browser.ts',
    'src/lib/course-quality-review/render-measurements.ts',
    'src/lib/openmaic/hooks/use-slide-background-style.ts',
    ...['html-scene', 'frame', 'resource', 'vector', 'capabilities', 'browser-audit'].map(file => `src/lib/openmaic/teaching-animation/${file}.ts`),
  ].map(source);
  for (const directory of ['src/components/openmaic/slide-renderer', 'src/components/openmaic/teaching-animation',
    'src/lib/openmaic/teaching-animation', 'packages/@openmaic/renderer/src'])
    browserFiles.push(...await filesUnder(source(directory), file => /\.(?:tsx?|css)$/.test(file)));
  const fontFiles: string[] = [source('packages/@openmaic/renderer/fonts.css'), source('packages/@openmaic/renderer/fonts.config.mjs')];
  for (const directory of ['node_modules/@fontsource/noto-sans-sc', 'node_modules/@fontsource/noto-serif-sc', 'node_modules/katex/dist', 'public/fonts/openmaic'])
    fontFiles.push(...await filesUnder(source(directory), file => /\.(?:woff2?|ttf|otf|css|js)$/.test(file)));
  let systemFonts: unknown;
  try {
    const { stdout } = await promisify(execFile)('fc-list', ['--format=%{file}\n'], { maxBuffer: 8 * 1024 * 1024 });
    const files = [...new Set(stdout.split('\n').filter(Boolean))];
    if (!files.length) throw new Error('Empty system font catalogue');
    fontFiles.push(...files); systemFonts = 'fontconfig-file-content-snapshot';
  } catch { systemFonts = { unavailable: true, noCrossInvocationCache: `${Date.now()}-${process.pid}` }; }
  const { launchSlideBrowser } = await import('../../src/lib/openmaic/generation/slide-browser');
  const browser = await launchSlideBrowser();
  try {
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    const { teachingAnimationAuditUrl } = await import('../../src/lib/openmaic/teaching-animation/browser-audit');
    const servedPages = [];
    const urls = [...new Set([teachingAnimationAuditUrl(),
      process.env.OPENPBL_LAYOUT_AUDIT_URL ?? new URL('/internal/slide-layout-audit', teachingAnimationAuditUrl()).href])];
    for (const url of urls) {
      await page.goto(url, { waitUntil: 'networkidle', timeout: 15_000 });
      const runtime = await page.evaluate(async () => {
        await document.fonts.ready;
        const styles = [...document.styleSheets].map(sheet => {
          try { return { complete: true, css: [...sheet.cssRules].map(rule => rule.cssText).join('\n') }; }
          catch { return { complete: false, css: sheet.href ?? 'unknown stylesheet' }; }
        });
        const scriptUrls = [...new Set([
          ...Array.from(document.scripts).map(script => script.src).filter(Boolean),
          ...performance.getEntriesByType('resource').map(entry => entry.name).filter(url => /\.js(?:\?|$)/.test(url)),
        ])].sort();
        return { userAgent: navigator.userAgent, devicePixelRatio: window.devicePixelRatio, styles, scriptUrls };
      });
      const { styles, scriptUrls, ...identity } = runtime;
      // Record actual served bytes even when Chromium uses a pinned release
      // and the host runner has newer checkout source.
      const scripts = await Promise.all(scriptUrls.map(async scriptUrl => {
        const response = await page.request.get(scriptUrl);
        if (!response.ok()) throw new Error(`Audit client asset unavailable: ${new URL(scriptUrl).pathname}`);
        return { path: new URL(scriptUrl).pathname, sha256: createHash('sha256').update(await response.body()).digest('hex') };
      }));
      servedPages.push({ path: new URL(page.url()).pathname, ...identity, scripts,
        actualStylesFingerprint: digest(styles), stylesComplete: styles.every(style => style.complete) });
    }
    return await fingerprintAuditContract({ browserFiles, fontFiles,
      compilerFiles: [
        ...await filesUnder(source('packages/@openmaic/generation/src'), file => /\.tsx?$/.test(file)),
        ...await filesUnder(source('packages/@openmaic/generation/dist'), file => /\.js$/.test(file)),
      ],
      browserIdentity: { version: browser.version(), platform: process.platform, arch: process.arch, systemFonts,
        servedPages,
        ...(servedPages.some(page => !page.stylesComplete) ? { noCrossInvocationCssCache: `${Date.now()}-${process.pid}` } : {}),
      },
    });
  } finally { await browser.close(); }
}

/** A complete resource audit survives a runner restart. Unavailable/partial
 * audits remain progress evidence and can never masquerade as checked frames. */
export async function cachedRenderResourceAudit<T extends { status: string }>(file: string,
  identity: { revision: string; input: unknown }, inspect: () => Promise<T>, hooks?: { onReuse?: () => void; onInspect?: () => void }): Promise<T> {
  const inputFingerprint = digest(identity.input);
  try {
    const saved = JSON.parse(await fs.readFile(file, 'utf8')) as { revision: string; inputFingerprint: string; audit: T };
    if (saved.revision === identity.revision && saved.inputFingerprint === inputFingerprint && saved.audit.status === 'checked') { hooks?.onReuse?.(); return saved.audit; }
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  await fs.mkdir(path.dirname(file), { recursive: true });
  const persist = async (target: string, value: unknown) => {
    const temporary = `${target}.${process.pid}.tmp`;
    await fs.writeFile(temporary, JSON.stringify(value, null, 2)); await fs.rename(temporary, target);
  };
  await persist(`${file}.progress.json`, { revision: identity.revision, inputFingerprint, status: 'running', at: Date.now() });
  hooks?.onInspect?.();
  const audit = await inspect();
  if (audit.status === 'checked') await persist(file, { revision: identity.revision, inputFingerprint, audit, at: Date.now() });
  await persist(`${file}.progress.json`, { revision: identity.revision, inputFingerprint, status: audit.status, at: Date.now() });
  return audit;
}
