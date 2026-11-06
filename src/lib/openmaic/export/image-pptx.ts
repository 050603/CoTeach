'use client';

import pptxgen from 'pptxgenjs';
import type { Scene } from '@openmaic/lib/types/stage';
import { createImageExportRenderer, prepareImageExportViews, type SlideExportProgress } from './render-slide-views';

export type PptxExportProgress = SlideExportProgress;

/** One rendered PNG per view; phased relationships expand only in the export. */
export async function buildImagePptxBlob(
  scenes: Scene[],
  onProgress?: (progress: PptxExportProgress) => void,
): Promise<Blob> {
  const slides = prepareImageExportViews(scenes);
  const pptx = new pptxgen();
  const width = 10;
  const height = width * (slides[0].slide.viewportRatio || 0.5625);
  const footerHeight = slides.some((entry) => entry.frameCount > 1) ? 0.24 : 0;
  pptx.defineLayout({ name: 'COURSE', width, height: height + footerHeight });
  pptx.layout = 'COURSE';
  const renderView = createImageExportRenderer();
  onProgress?.({ completed: 0, total: slides.length });

  // Render sequentially to bound DOM and bitmap memory for long courses.
  for (const [index, entry] of slides.entries()) {
    const scene = entry.scene;
    try {
      const { slide, data } = await renderView(entry);
      const page = pptx.addSlide();
      const ratio = slide.viewportRatio || 0.5625;
      // Mixed-size source pages retain their proportions within the deck.
      const imageWidth = Math.min(width, height / ratio);
      const imageHeight = imageWidth * ratio;
      page.background = { color: 'FFFFFF' };
      page.addImage({ data, x: (width - imageWidth) / 2, y: (height - imageHeight) / 2, w: imageWidth, h: imageHeight });
      if (entry.label) {
        page.addText(entry.label, { x: 0.14, y: height, w: width - 0.28, h: footerHeight,
          fontFace: slide.theme.fontName, fontSize: 9, color: '64748B', margin: 0, fit: 'shrink' });
      }
      const notes = (scene.actions ?? []).filter((action) => action.type === 'speech').map((action) => action.text).join('\n');
      if (notes || entry.label) page.addNotes([entry.label, notes].filter(Boolean).join('\n'));
      onProgress?.({ completed: index + 1, total: slides.length });
    } catch (error) {
      throw new Error(`第 ${entry.sourceSlideIndex + 1} 页“${scene.title || '未命名'}”${entry.frameCount > 1 ? `（步骤 ${entry.frameIndex + 1}/${entry.frameCount}）` : ''}导出失败：${error instanceof Error ? error.message : '请重试'}`);
    }
  }
  return await pptx.write({ outputType: 'blob' }) as Blob;
}
