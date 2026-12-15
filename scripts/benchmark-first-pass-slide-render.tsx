import React from 'react';
import { createRoot } from 'react-dom/client';
import { ReadonlySlideCanvas } from '../src/components/openmaic/slide-renderer/Editor/ReadonlySlideCanvas';
import { inspectRenderedSlide, measureSlideElements } from '../src/lib/course-quality-review/render-measurements';
import type { Scene } from '../src/lib/openmaic/types/stage';
import type { GeneratedSlideContent } from '../src/lib/openmaic/types/generation';
import { I18nProvider } from '../src/lib/openmaic/hooks/use-i18n';
import type { TeachingAnimationCursor } from '../src/lib/openmaic/teaching-animation/types';

const root = createRoot(document.getElementById('root')!);
Object.assign(window, {
  benchmarkAnimationFrame: async (cursor: TeachingAnimationCursor) => {
    const { TeachingAnimationPlayer } = await import('../src/components/openmaic/teaching-animation/teaching-animation-player');
    root.render(<div style={{ width: 1000, height: 563 }}><TeachingAnimationPlayer {...cursor} /></div>);
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const player = document.querySelector('[data-teaching-animation]');
    if (player?.getAttribute('data-teaching-animation') !== cursor.resource.id || Number(player.getAttribute('data-animation-beat-index')) !== cursor.beatIndex) {
      throw new Error('TeachingAnimationPlayer did not render the frozen beat');
    }
    const style = player.querySelector('[data-animation-html-host]')?.shadowRoot?.querySelector<HTMLLinkElement>('link[rel="stylesheet"]');
    if (style && !style.sheet) await new Promise<void>((resolve, reject) => {
      const limit = setTimeout(() => reject(new Error('Frozen formula stylesheet unavailable')), 5000);
      style.addEventListener('load', () => { clearTimeout(limit); resolve(); }, { once: true });
      style.addEventListener('error', () => { clearTimeout(limit); reject(new Error('Frozen formula stylesheet unavailable')); }, { once: true });
    });
    await document.fonts.ready;
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  },
  benchmarkRender: async (content: GeneratedSlideContent, id: string) => {
    const scene = { id, stageId: 'benchmark', type: 'slide', title: id, order: 0, actions: [], content: { type: 'slide', canvas: { id, viewportSize: 1000, viewportRatio: 0.5625, ...content } } } as Scene;
    root.render(<I18nProvider locale="zh-CN"><ReadonlySlideCanvas scene={scene} /></I18nProvider>);
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    await document.fonts.ready;
    await Promise.all([...document.querySelectorAll('img')].map((image) => image.decode().catch(() => undefined)));
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const canvas = document.querySelector<HTMLElement>('[data-review-canvas]');
    if (!canvas) throw new Error('ReadonlySlideCanvas did not mount');
    const measurements = measureSlideElements(canvas, content.elements);
    return { method: 'ReadonlySlideCanvas Chromium native 1000x562.5', issues: inspectRenderedSlide(id, measurements), measurements };
  },
});
