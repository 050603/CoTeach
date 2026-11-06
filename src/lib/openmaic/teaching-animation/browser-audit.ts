import { createHash } from 'node:crypto';
import type { Browser, Page } from 'playwright-core';
import type { TeachingAnimationAuditFrameCursor, TeachingAnimationBatchAudit } from '@/app/internal/teaching-animation-audit/teaching-animation-audit-client';
import { generationCapacitySnapshot, refreshGenerationScheduling, withGenerationResource } from '@/lib/course-generation/scheduling-controller';
import { launchSlideBrowser } from '../generation/slide-browser';
import { isAbortError, throwIfAborted } from '../generation/generation-retry';
import { sampleTeachingAnimationNodeStates } from './html-scene';
import { teachingAnimationSampleProgresses } from './frame';
import type { TeachingAnimationBrowserAudit, TeachingAnimationResource } from './types';
import { TeachingAnimationSvgPaintAccumulator } from './svg-paint-evidence';
import { TEACHING_ANIMATION_REFERENCE_STAGE_SIZES } from './capabilities';
import { TEACHING_ANIMATION_AUDIT_RENDERER_VERSION } from './layout-receipt';

const stages = TEACHING_ANIMATION_REFERENCE_STAGE_SIZES;
const samplingVersion = 'authored-boundaries-distinct-interiors-v1';
let browser: Browser | undefined;
let launching: Promise<Browser> | undefined;
const pages = new Set<Page>();
const available: Page[] = [];
let concurrency = 1;
let inFlight = 0;
let idle: ReturnType<typeof setTimeout> | undefined;
type Waiter = { grant: () => void; signal?: AbortSignal; cancel: () => void };
const waiting: Waiter[] = [];
const cache = new Map<string, TeachingAnimationBrowserAudit>();
const fingerprint = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** Lowering capacity affects only future sessions; no paid or active frame is
 * interrupted. Each page is exclusively leased for one immutable resource. */
export function configureTeachingAnimationAuditPool(options: { concurrency: number }): void {
  concurrency = Number.isFinite(options.concurrency) ? Math.max(1, Math.min(2, Math.floor(options.concurrency))) : 1;
  while (available.length > concurrency) {
    const page = available.pop()!; pages.delete(page); void page.close().catch(() => undefined);
  }
  drain();
}
export function teachingAnimationAuditPoolSnapshot(): { target: number; inFlight: number; waiting: number } {
  return { target: concurrency, inFlight, waiting: waiting.length };
}
function drain() {
  while (waiting.length && inFlight < concurrency) {
    const waiter = waiting.shift()!; waiter.signal?.removeEventListener('abort', waiter.cancel);
    if (waiter.signal?.aborted) { waiter.cancel(); continue; }
    inFlight++; waiter.grant();
  }
}
function acquire(signal?: AbortSignal): Promise<void> {
  throwIfAborted(signal);
  if (idle) clearTimeout(idle);
  return new Promise((grant, reject) => {
    const waiter: Waiter = { grant, signal, cancel: () => {
      const index = waiting.indexOf(waiter); if (index >= 0) waiting.splice(index, 1);
      reject(new DOMException('Aborted', 'AbortError'));
    } };
    waiting.push(waiter); signal?.addEventListener('abort', waiter.cancel, { once: true }); drain();
  });
}
export function teachingAnimationAuditUrl(): string {
  const slideUrl = process.env.OPENPBL_LAYOUT_AUDIT_URL?.trim();
  const url = new URL(process.env.OPENPBL_ANIMATION_AUDIT_URL?.trim()
    || (slideUrl ? new URL('/internal/teaching-animation-audit', slideUrl).href
      : `http://127.0.0.1:${process.env.PORT?.trim() || '3000'}/internal/teaching-animation-audit`));
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || !['http:', 'https:'].includes(url.protocol)) throw new Error('Teaching animation audit URL must use HTTP on a loopback host');
  return url.href;
}
export async function closeTeachingAnimationAuditBrowser(): Promise<void> {
  if (idle) clearTimeout(idle);
  const current = browser; browser = undefined; launching = undefined; pages.clear(); available.length = 0; cache.clear();
  await current?.close().catch(() => undefined);
}
async function getPage(signal?: AbortSignal): Promise<Page> {
  const saved = available.pop(); if (saved && browser?.isConnected() && !saved.isClosed()) return saved;
  if (saved) pages.delete(saved);
  if (!browser?.isConnected()) {
    launching ??= launchSlideBrowser();
    try { browser = await launching; } finally { launching = undefined; }
    cache.clear();
  }
  const auditUrl = teachingAnimationAuditUrl(); const origin = new URL(auditUrl).origin;
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } }); pages.add(page);
  const cancel = () => { void page.close().catch(() => undefined); };
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    throwIfAborted(signal);
    await page.route('**/*', (route) => {
      const url = route.request().url();
      return url.startsWith('data:') || url.startsWith('blob:') || new URL(url).origin === origin ? route.continue() : route.abort();
    });
    await page.goto(auditUrl, { waitUntil: 'networkidle', timeout: 15_000 });
    await page.waitForFunction(() => typeof window.__openPblAuditTeachingAnimationBatch === 'function'
      && typeof window.__openPblTeachingAnimationAuditEnvironment === 'function', undefined, { timeout: 10_000 });
  } catch (error) { pages.delete(page); await page.close().catch(() => undefined); throw error; }
  finally { signal?.removeEventListener('abort', cancel); }
  return page;
}
export function teachingAnimationAuditFramePlan(resource: TeachingAnimationResource): TeachingAnimationAuditFrameCursor[] {
  const frames: TeachingAnimationAuditFrameCursor[] = [];
  for (const stage of stages) {
    const measuredStates = new Set<string>();
    for (const [beatIndex, beat] of resource.beats.entries()) for (const progress of teachingAnimationSampleProgresses(beat)) {
      const sampledState = JSON.stringify([...sampleTeachingAnimationNodeStates(resource, beatIndex, progress, beat.durationMs)]);
      const explicitFrame = progress === 0 || progress === 1 || beat.keyframes?.some(({ at }) => at === progress);
      if (!explicitFrame && measuredStates.has(sampledState)) continue;
      measuredStates.add(sampledState);
      frames.push({ beatIndex, progress, eventDurationMs: beat.durationMs, ...stage });
    }
  }
  return frames;
}
function auditIdentity(resource: TeachingAnimationResource, frames: TeachingAnimationAuditFrameCursor[]) {
  return { resourceFingerprint: fingerprint(resource), rendererVersion: TEACHING_ANIMATION_AUDIT_RENDERER_VERSION,
    viewportFingerprint: fingerprint(stages), samplingFingerprint: fingerprint([samplingVersion, frames]) };
}
/** environmentFingerprint must come from this browser's live environment API,
 * never from the stored receipt itself. Partial/old-capability evidence fails. */
export function canReuseTeachingAnimationBrowserAudit(resource: TeachingAnimationResource, audit: TeachingAnimationBrowserAudit,
  environmentFingerprint: string): boolean {
  const receipt = audit.receipt;
  if (audit.status !== 'checked' || audit.method !== 'teaching-animation-player-chromium-v2'
    || audit.svgPaint?.status !== 'checked' || !receipt?.complete
    || receipt.version !== 'animation-audit-receipt-v1' || receipt.environmentFingerprint !== environmentFingerprint) return false;
  const frames = teachingAnimationAuditFramePlan(resource); const identity = auditIdentity(resource, frames);
  return audit.resourceId === resource.id && audit.framesChecked === frames.length && audit.svgPaint.framesChecked === frames.length
    && (audit.layoutMeasurements?.playerReceipt ?? 0) + (audit.layoutMeasurements?.fresh ?? 0) === frames.length
    && Object.entries(identity).every(([key, value]) => receipt[key as keyof typeof identity] === value);
}
/** The full resource crosses loopback once. The browser commits and measures
 * the unchanged sampling set locally; no model or external network is used. */
export async function auditTeachingAnimationInBrowser(resource: TeachingAnimationResource,
  options?: { signal?: AbortSignal; previousAudit?: TeachingAnimationBrowserAudit }): Promise<TeachingAnimationBrowserAudit> {
  return withScheduledAnimationBrowser(() => auditTeachingAnimationWithPage(resource, options), options?.signal);
}
async function withScheduledAnimationBrowser<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  throwIfAborted(signal);
  await refreshGenerationScheduling();
  const synchronizePageCapacity = () => configureTeachingAnimationAuditPool({ concurrency: Math.max(1, generationCapacitySnapshot().pools.browser.limit) });
  synchronizePageCapacity();
  return withGenerationResource('browser', () => {
    synchronizePageCapacity();
    return work();
  }, { signal });
}
function releasePage(target: Page | undefined, reusable: boolean): Promise<void> {
  const close = target && pages.has(target) && (!reusable || target.isClosed() || available.length >= concurrency);
  if (target && pages.has(target)) {
    if (close) pages.delete(target);
    else available.push(target);
  }
  inFlight--; drain();
  if (inFlight === 0 && waiting.length === 0) { idle = setTimeout(() => void closeTeachingAnimationAuditBrowser(), 30_000); idle.unref?.(); }
  return close ? target!.close().catch(() => undefined) : Promise.resolve();
}
/** A static page is an exact completed player frame, including authored hidden
 * nodes and final transforms. It never expands all historical board content. */
export async function captureTeachingAnimationFinalFrame(resource: TeachingAnimationResource,
  options?: { signal?: AbortSignal }): Promise<Buffer> {
  if (!resource.beats.length) throw new Error('互动白板没有可捕获的最终画面');
  return withScheduledAnimationBrowser(async () => {
    await acquire(options?.signal);
    let target: Page | undefined; let reusable = false;
    let cancel: (() => void) | undefined; let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      target = await getPage(options?.signal); throwIfAborted(options?.signal);
      const capture = async () => {
        const last = resource.beats[resource.beats.length - 1];
        const frame = await target!.evaluate(async (input) => {
          if (!window.__openPblAuditTeachingAnimation) throw new Error('Teaching animation player unavailable');
          return window.__openPblAuditTeachingAnimation(input);
        }, { resource, beatIndex: resource.beats.length - 1, progress: 1,
          eventDurationMs: last.durationMs, width: resource.width, height: resource.height });
        if (frame.error) throw new Error(frame.error);
        if (!frame.visibleNodeIds.length) throw new Error('互动白板最终画面没有可见教学内容');
        const root = target!.locator('[data-teaching-animation]');
        const bounds = await root.boundingBox();
        if (!bounds || Math.abs(bounds.width - resource.width) > 0.1 || Math.abs(bounds.height - resource.height) > 0.1)
          throw new Error('互动白板最终画面尺寸不匹配');
        return root.screenshot({ type: 'png', animations: 'disabled', scale: 'css', timeout: 10_000 });
      };
      const bounded = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('互动白板最终画面捕获超时')), 10_000); timer.unref?.();
        cancel = () => reject(new DOMException('Aborted', 'AbortError'));
        if (options?.signal?.aborted) cancel(); else options?.signal?.addEventListener('abort', cancel, { once: true });
      });
      const png = await Promise.race([capture(), bounded]);
      throwIfAborted(options?.signal);
      if (!png.length) throw new Error('互动白板最终画面为空');
      reusable = true;
      return png;
    } finally {
      if (timer) clearTimeout(timer);
      if (cancel) options?.signal?.removeEventListener('abort', cancel);
      await releasePage(target, reusable);
    }
  }, options?.signal);
}
async function auditTeachingAnimationWithPage(resource: TeachingAnimationResource,
  options?: { signal?: AbortSignal; previousAudit?: TeachingAnimationBrowserAudit }): Promise<TeachingAnimationBrowserAudit> {
  await acquire(options?.signal);
  const base = { resourceId: resource.id, method: 'teaching-animation-player-chromium-v2' as const };
  let target: Page | undefined; let reusable = true; let framesChecked = 0;
  let cancel: (() => void) | undefined;
  try {
    throwIfAborted(options?.signal); target = await getPage(options?.signal); throwIfAborted(options?.signal);
    const environment = await target.evaluate(() => window.__openPblTeachingAnimationAuditEnvironment!());
    const environmentFingerprint = fingerprint(environment);
    const frames = teachingAnimationAuditFramePlan(resource); const identity = auditIdentity(resource, frames);
    const key = fingerprint([identity, environmentFingerprint]);
    const saved = options?.previousAudit ?? cache.get(key);
    if (saved && canReuseTeachingAnimationBrowserAudit(resource, saved, environmentFingerprint)) return structuredClone(saved);
    let timer: ReturnType<typeof setInterval> | undefined;
    const inspection = target.evaluate(async (input) => {
      if (!window.__openPblAuditTeachingAnimationBatch) throw new Error('Teaching animation player batch auditor unavailable');
      return await window.__openPblAuditTeachingAnimationBatch(input);
    }, { resource, frames });
    const timeout = new Promise<never>((_resolve, reject) => {
      let progress = -1; let lastProgress = Date.now(); let polling = false;
      timer = setInterval(() => {
        if (Date.now() - lastProgress >= 10_000) { reject(new Error('Teaching animation batch audit timed out')); return; }
        if (polling) return; polling = true;
        void target!.evaluate(() => window.__openPblTeachingAnimationAuditProgress).then((current) => {
          if (typeof current === 'number' && current !== progress) { progress = current; lastProgress = Date.now(); }
        }).catch(() => undefined).finally(() => { polling = false; });
      }, 1_000); timer.unref?.();
    });
    const aborted = new Promise<never>((_resolve, reject) => {
      cancel = () => reject(new DOMException('Aborted', 'AbortError'));
      if (options?.signal?.aborted) cancel(); else options?.signal?.addEventListener('abort', cancel, { once: true });
    });
    const batch: TeachingAnimationBatchAudit = await Promise.race([inspection, timeout, aborted]).finally(() => { if (timer) clearInterval(timer); });
    const issues = new Set<string>(); const paint = new TeachingAnimationSvgPaintAccumulator();
    const layoutMeasurements = { playerReceipt: 0, fresh: 0 };
    const reached = new Map<string, Set<string>>();
    for (const [index, frame] of batch.frames.entries()) {
      if (frame.error) throw new Error(frame.error);
      const cursor = frames[index]; if (!cursor) throw new Error('Teaching animation audit returned unexpected frames');
      throwIfAborted(options?.signal); framesChecked++;
      const stage = `${cursor.width}×${cursor.height}`;
      paint.add(stage, cursor.beatIndex, frame.svgPaint);
      if (frame.layoutMeasurement === 'player-receipt') layoutMeasurements.playerReceipt++; else layoutMeasurements.fresh++;
      frame.issues.forEach((issue) => issues.add(`${stage}：${issue}`));
      const visible = reached.get(stage) ?? new Set<string>(); reached.set(stage, visible);
      frame.visibleNodeIds.forEach((id) => visible.add(id));
    }
    if (!batch.complete || batch.frames.length !== frames.length) throw new Error('Teaching animation audit returned incomplete frame evidence');
    const intended = resource.beats.flatMap((beat) => beat.states ?? []).filter((state) => state.visible !== false);
    for (const stage of stages) for (const { nodeId } of intended)
      if (!reached.get(`${stage.width}×${stage.height}`)?.has(nodeId)) issues.add(`${stage.width}×${stage.height}：教学节点“${nodeId}”在实际播放器中始终不可见`);
    const svgPaint = paint.finish(); svgPaint.issues.forEach((issue) => issues.add(issue));
    const messages = [...issues]; const diagnosticOnly = new Set(svgPaint.diagnosticOnlyIssues);
    const audit: TeachingAnimationBrowserAudit = { ...base, status: 'checked', issues: messages,
      diagnosticOnlyIssueIndexes: messages.flatMap((message, index) => diagnosticOnly.has(message) ? [index] : []),
      framesChecked, svgPaint: svgPaint.evidence, layoutMeasurements,
      ...(svgPaint.evidence.status === 'checked' ? { receipt: { version: 'animation-audit-receipt-v1' as const,
        ...identity, environmentFingerprint: fingerprint(batch.environment), complete: true as const } } : {}) };
    if (audit.receipt) {
      if (cache.size >= 64) cache.delete(cache.keys().next().value!);
      cache.set(fingerprint([identity, audit.receipt.environmentFingerprint]), audit);
    }
    return structuredClone(audit);
  } catch (error) {
    reusable = false;
    throwIfAborted(options?.signal); if (isAbortError(error)) throw error;
    return { ...base, status: 'unavailable', issues: [], framesChecked, reason: error instanceof Error ? error.message : String(error) };
  } finally {
    if (cancel) options?.signal?.removeEventListener('abort', cancel);
    await releasePage(target, reusable);
  }
}
