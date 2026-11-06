'use client';

import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { TeachingAnimationPlayer } from '@/components/openmaic/teaching-animation/teaching-animation-player';
import { isTeachingAnimationNodePainted, measureTeachingAnimationHtmlScene } from '@/components/openmaic/teaching-animation/teaching-animation-html-player';
import { readTeachingAnimationLayout, teachingAnimationAuditEnvironment } from '@/lib/openmaic/teaching-animation/layout-receipt';
import { inspectTeachingAnimationSvgPaint, type TeachingAnimationSvgPaintFrame } from '@/lib/openmaic/teaching-animation/svg-paint-audit';
import type { TeachingAnimationCursor } from '@/lib/openmaic/teaching-animation/types';

export type TeachingAnimationAuditFrameCursor = Omit<TeachingAnimationCursor, 'resource'> & { width: number; height: number };
type AuditInput = TeachingAnimationAuditFrameCursor & Pick<TeachingAnimationCursor, 'resource'>;
export type TeachingAnimationFrameAudit = { issues: string[]; visibleNodeIds: string[]; svgPaint?: TeachingAnimationSvgPaintFrame; layoutMeasurement?: 'player-receipt' | 'fresh'; error?: string };
export type TeachingAnimationBatchAudit = { frames: TeachingAnimationFrameAudit[]; environment: string; complete: boolean };
declare global {
  interface Window {
    __openPblAuditTeachingAnimation?: (input: AuditInput) => Promise<TeachingAnimationFrameAudit>;
    __openPblAuditTeachingAnimationBatch?: (input: { resource: TeachingAnimationCursor['resource']; frames: TeachingAnimationAuditFrameCursor[] }) => Promise<TeachingAnimationBatchAudit>;
    __openPblTeachingAnimationAuditEnvironment?: () => string;
    __openPblTeachingAnimationAuditProgress?: number;
  }
}
const nextPaint = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
const yieldBrowser = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** One resource session owns the production player. flushSync commits every
 * absolute frame and the player's layout effect deposits an exact receipt;
 * geometry reads force current style/layout without four idle rAFs per frame. */
export function TeachingAnimationAuditClient() {
  const [pending, setPending] = useState<(AuditInput & { sequence: number }) | null>(null);
  const container = useRef<HTMLDivElement>(null);
  const sequence = useRef(0);
  const savedResource = useRef<{ key: string; resource: TeachingAnimationCursor['resource']; ready: boolean } | null>(null);
  useEffect(() => {
    let active = true;
    let serial: Promise<unknown> = Promise.resolve();
    const enqueue = <T,>(run: () => Promise<T>): Promise<T> => {
      const result = serial.catch(() => undefined).then(run); serial = result; return result;
    };
    const runFrame = async (input: AuditInput): Promise<TeachingAnimationFrameAudit> => {
      if (!active) throw new Error('Teaching animation audit session disposed');
      const key = savedResource.current?.resource === input.resource ? savedResource.current.key : JSON.stringify(input.resource);
      if (savedResource.current?.key !== key) savedResource.current = { key, resource: input.resource, ready: false };
      const session = savedResource.current;
      const commit = () => flushSync(() => setPending({ ...input, resource: session.resource, sequence: ++sequence.current }));
      commit();
      if (input.resource.version === 1) {
        const deadline = performance.now() + 5_000;
        while ([...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')].some((link) => !link.sheet)) {
          if (!active) throw new Error('Teaching animation audit session disposed');
          if (performance.now() >= deadline) return { issues: [], visibleNodeIds: [], error: 'Teaching animation player or local stylesheet unavailable' };
          await nextPaint();
        }
        const text = input.resource.layers.flatMap((layer) => layer.kind === 'text' ? [layer.text] : []).join('');
        if (text) await document.fonts?.load('normal 500 32px "Noto Sans SC"', text);
        await document.fonts?.ready;
        if (!active) throw new Error('Teaching animation audit session disposed');
        commit(); await nextPaint(); await nextPaint();
        const player = container.current?.querySelector('[data-teaching-animation]');
        if (!player) return { issues: [], visibleNodeIds: [], error: 'Teaching animation player unavailable' };
        return { issues: [], visibleNodeIds: [...player.querySelectorAll('[data-animation-layer]')]
          .map((layer) => layer.getAttribute('data-animation-layer')!) };
      }
      let root = container.current?.querySelector('[data-animation-html-host]')?.shadowRoot;
      if (!session.ready || document.fonts?.status === 'loading') {
        // Read the live subtree: Strict Mode can remove the first stylesheet.
        const deadline = performance.now() + 5_000;
        while (!root || [...root.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'),
          ...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')].some((link) => !link.sheet)) {
          if (!active) throw new Error('Teaching animation audit session disposed');
          if (performance.now() >= deadline) return { issues: [], visibleNodeIds: [], error: 'Teaching animation player or local stylesheet unavailable' };
          await nextPaint(); root = container.current?.querySelector('[data-animation-html-host]')?.shadowRoot;
        }
        // Trigger font discovery using the now-loaded shadow styles before
        // waiting. A ready promise observed before style/layout can be stale.
        root.host.getBoundingClientRect();
        await document.fonts?.ready;
        if (!active) throw new Error('Teaching animation audit session disposed');
        session.ready = true; commit();
        root = container.current?.querySelector('[data-animation-html-host]')?.shadowRoot;
      }
      if (!root) return { issues: [], visibleNodeIds: [], error: 'Teaching animation player unavailable' };
      const receipt = readTeachingAnimationLayout(root, { ...input, resource: session.resource });
      const issues = receipt ?? measureTeachingAnimationHtmlScene(root);
      const svgPaint = inspectTeachingAnimationSvgPaint(root);
      for (const node of root.querySelectorAll('[data-animation-path-error],[data-animation-rotation-error]'))
        issues.push(`教学节点“${node.getAttribute('data-node')}”的路径或旋转几何无法执行`);
      const visibleNodeIds = [...root.querySelectorAll<HTMLElement>('[data-node]')]
        .filter((node) => isTeachingAnimationNodePainted(node)).map((node) => node.getAttribute('data-node')!);
      return { issues: [...new Set(issues)], visibleNodeIds, svgPaint, layoutMeasurement: receipt ? 'player-receipt' : 'fresh' };
    };
    window.__openPblAuditTeachingAnimation = (input) => enqueue(() => runFrame(input));
    window.__openPblAuditTeachingAnimationBatch = (input) => enqueue(async () => {
      const frames: TeachingAnimationFrameAudit[] = [];
      window.__openPblTeachingAnimationAuditProgress = 0;
      let initialEnvironment: string | undefined;
      for (const [index, cursor] of input.frames.entries()) {
        const frame = await runFrame({ ...cursor, resource: input.resource }); frames.push(frame);
        window.__openPblTeachingAnimationAuditProgress = frames.length;
        initialEnvironment ??= teachingAnimationAuditEnvironment(document);
        if (frame.error) break;
        // Yield periodically for cancellation, browser housekeeping and font
        // events, without introducing a display-refresh wait for every frame.
        if (index % 32 === 31) await yieldBrowser();
      }
      const environment = teachingAnimationAuditEnvironment(document);
      return { frames, complete: frames.length === input.frames.length && !frames.some((frame) => frame.error)
        && initialEnvironment === environment, environment };
    });
    window.__openPblTeachingAnimationAuditEnvironment = () => teachingAnimationAuditEnvironment(document);
    return () => {
      active = false;
      delete window.__openPblAuditTeachingAnimation; delete window.__openPblAuditTeachingAnimationBatch;
      delete window.__openPblTeachingAnimationAuditEnvironment;
      delete window.__openPblTeachingAnimationAuditProgress;
    };
  }, []);
  return <div ref={container} style={{ width: pending?.width ?? 1162, height: pending?.height ?? 714 }}>
    {pending ? <TeachingAnimationPlayer {...pending} measurementRevision={pending.sequence} /> : null}
  </div>;
}
