'use client';

import type { Slide } from '@openmaic/dsl';
import type { Scene, SlideContent } from '@openmaic/lib/types/stage';
import { isMediaPlaceholder, useMediaGenerationStore } from '@openmaic/lib/store/media-generation';
import { blobToDataUrl, renderPlaybackSlideImage } from './playback-slide-image';
import { expandRelationshipExportSlides, type RelationshipExportSlide } from './relationship-slides';

export type SlideExportProgress = { completed: number; total: number };
export type ImageExportView = RelationshipExportSlide & { scene: Scene & { content: SlideContent } };

/** Inline visual assets before capture so CORS cannot silently omit them. */
function createImageLoader() {
  const cache = new Map<string, Promise<string>>();
  return (src: string): Promise<string> => {
    if (src.startsWith('data:')) return Promise.resolve(src);
    const cached = cache.get(src);
    if (cached) return cached;
    const pending = (async () => {
      if (isMediaPlaceholder(src)) throw new Error('页面图片尚未就绪，请完成素材生成后重试');
      const url = new URL(src, window.location.href);
      if (!['http:', 'https:', 'blob:'].includes(url.protocol)) {
        throw new Error('页面图片尚未就绪，请完成素材生成后重试');
      }
      const signal = AbortSignal.timeout(30_000);
      const response = url.origin === window.location.origin || url.protocol === 'blob:'
        ? await fetch(url.href, { credentials: 'same-origin', signal })
        : await fetch('/api/proxy-media', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ url: url.href }),
            signal,
          });
      if (!response.ok) throw new Error(`页面图片下载失败（HTTP ${response.status}）`);
      return blobToDataUrl(await response.blob());
    })();
    cache.set(src, pending);
    return pending;
  };
}

async function inlineSlideImages(slide: Slide, stageId: string, load: (src: string) => Promise<string>): Promise<Slide> {
  const background = slide.background?.type === 'image' && slide.background.image
    ? { ...slide.background, image: { ...slide.background.image, src: await load(slide.background.image.src) } }
    : slide.background;
  // The editor keeps generated-media placeholders in the document while its
  // store owns the completed URLs. Resolve only tasks belonging to this stage.
  const needsMediaStore = slide.elements.some((element) =>
    (element.type === 'image' && isMediaPlaceholder(element.src))
    || (element.type === 'video' && (element.mediaRef || isMediaPlaceholder(element.src || ''))));
  const tasks = needsMediaStore ? useMediaGenerationStore.getState().tasks : undefined;
  const elements = await Promise.all(slide.elements.map(async (element) => {
    if (element.type === 'image') {
      const task = tasks?.[element.src];
      const src = task && task.stageId === stageId && task.status === 'done' && task.objectUrl ? task.objectUrl : element.src;
      return { ...element, src: await load(src) };
    }
    if (element.type === 'shape' && element.pattern) return { ...element, pattern: await load(element.pattern) };
    if (element.type === 'video') {
      const task = tasks?.[element.mediaRef || element.src || ''];
      const resolved = task && task.stageId === stageId && task.status === 'done' ? task : undefined;
      const poster = resolved?.poster || element.poster;
      const src = resolved?.objectUrl || element.src;
      return { ...element, autoplay: false,
        src: poster ? src : src ? await load(src) : undefined,
        ...(poster ? { poster: await load(poster) } : {}) };
    }
    return element;
  }));
  return { ...slide, background, elements };
}

/** Both static document formats use exactly the same projected views. */
export function prepareImageExportViews(scenes: Scene[]): ImageExportView[] {
  const slideScenes = scenes.filter((scene): scene is Scene & { content: SlideContent } => scene.content.type === 'slide');
  if (!slideScenes.length) throw new Error('课程中暂无可导出的课件页面');
  return expandRelationshipExportSlides(slideScenes.map((scene) => scene.content.canvas))
    .map((entry) => ({ ...entry, scene: slideScenes[entry.sourceSlideIndex] }));
}

/** One cache and one sequential capture per view bounds long-course memory. */
export function createImageExportRenderer(): (view: ImageExportView) => Promise<{ slide: Slide; data: string }> {
  const loadImage = createImageLoader();
  return async (view) => {
    const slide = await inlineSlideImages(view.slide, view.scene.stageId, loadImage);
    const data = await renderPlaybackSlideImage({ ...view.scene, type: 'slide', content: { ...view.scene.content, canvas: slide } });
    if (typeof data !== 'string' || !data.startsWith('data:image/png;base64,')) throw new Error('页面图片生成失败');
    return { slide, data };
  };
}
