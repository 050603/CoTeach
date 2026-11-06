'use client';

import { PDFDocument } from 'pdf-lib';
import type { Scene } from '@openmaic/lib/types/stage';
import { createImageExportRenderer, prepareImageExportViews, type SlideExportProgress } from './render-slide-views';

/** Rasterize Chinese labels with the browser's course fonts instead of
 * assuming that the PDF standard fonts contain Chinese glyphs. */
async function footerPng(label: string, fontName: string): Promise<string> {
  const font = `24px ${JSON.stringify(fontName || 'Noto Sans SC')}, "Noto Sans SC", sans-serif`;
  await document.fonts?.load(font);
  const canvas = document.createElement('canvas');
  canvas.width = 2000;
  canvas.height = 48;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('PDF 步骤标注无法绘制，请重试');
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = '#64748b';
  context.font = font;
  context.textBaseline = 'middle';
  context.fillText(label, 28, 24, canvas.width - 56);
  return canvas.toDataURL('image/png');
}

/** Preserve actual playback pixels and source aspect ratios in every PDF page.
 * Relationship views expand here without changing saved classroom scenes. */
export async function buildImagePdfBlob(
  scenes: Scene[],
  onProgress?: (progress: SlideExportProgress) => void,
): Promise<Blob> {
  const views = prepareImageExportViews(scenes);
  const renderView = createImageExportRenderer();
  const pdf = await PDFDocument.create();
  pdf.setProducer('CoTeach');
  onProgress?.({ completed: 0, total: views.length });
  for (const [index, view] of views.entries()) {
    try {
      const { slide, data } = await renderView(view);
      const width = 720;
      const height = width * (slide.viewportRatio || 0.5625);
      const footerHeight = view.label ? 17.28 : 0;
      const page = pdf.addPage([width, height + footerHeight]);
      const image = await pdf.embedPng(data);
      page.drawImage(image, { x: 0, y: footerHeight, width, height });
      if (view.label) {
        const footer = await pdf.embedPng(await footerPng(view.label, slide.theme.fontName));
        page.drawImage(footer, { x: 0, y: 0, width, height: footerHeight });
      }
      onProgress?.({ completed: index + 1, total: views.length });
    } catch (error) {
      throw new Error(`第 ${view.sourceSlideIndex + 1} 页“${view.scene.title || '未命名'}”${view.frameCount > 1 ? `（步骤 ${view.frameIndex + 1}/${view.frameCount}）` : ''}导出失败：${error instanceof Error ? error.message : '请重试'}`);
    }
  }
  return new Blob([Uint8Array.from(await pdf.save())], { type: 'application/pdf' });
}
