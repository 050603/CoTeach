import type { Slide } from '@openmaic/dsl';
import type { Scene } from '@openmaic/lib/types/stage';
import {
  getRelationshipFrameCount,
  getRelationshipFrameLabel,
  projectRelationshipSlide,
} from '@openmaic/lib/relationship-presentation';

export interface RelationshipExportSlide {
  slide: Slide;
  sourceSlideIndex: number;
  frameIndex: number;
  frameCount: number;
  label?: string;
}

/** Flatten one view so renderers cannot apply the default frame a second time. */
export function projectRelationshipExportSlide(slide: Slide, frameIndex = 0): Slide {
  if (!Number.isSafeInteger(frameIndex) || frameIndex < 0 || frameIndex >= getRelationshipFrameCount(slide)) {
    throw new Error('关系图步骤超出当前页面范围');
  }
  const projected = projectRelationshipSlide(slide, frameIndex);
  if (!projected.relationshipPresentation) return projected;
  const flattened = { ...projected };
  delete flattened.relationshipPresentation;
  return flattened;
}

export function projectRelationshipExportScene(scene: Scene, frameIndex = 0): Scene {
  if (scene.content.type !== 'slide') throw new Error('仅支持 PPT 页面');
  const canvas = projectRelationshipExportSlide(scene.content.canvas, frameIndex);
  return canvas === scene.content.canvas ? scene : { ...scene, type: 'slide', content: { ...scene.content, canvas } };
}

/** Course scenes stay unchanged; only static export pages expand. Keeping the
 * first canvas ID makes existing slide hyperlinks land on its first step. */
export function expandRelationshipExportSlides(slides: Slide[]): RelationshipExportSlide[] {
  const usedIds = new Set(slides.map((slide) => slide.id));
  return slides.flatMap((source, sourceSlideIndex) => {
    const frameCount = getRelationshipFrameCount(source);
    return Array.from({ length: frameCount }, (_, frameIndex) => {
      let slide = projectRelationshipExportSlide(source, frameIndex);
      if (frameIndex > 0) {
        const base = `${source.id}__relationship-step-${frameIndex + 1}`;
        let id = base;
        for (let suffix = 2; usedIds.has(id); suffix++) id = `${base}-${suffix}`;
        usedIds.add(id);
        slide = { ...slide, id };
      }
      const frameLabel = getRelationshipFrameLabel(source, frameIndex);
      const label = frameCount > 1
        ? `原第 ${sourceSlideIndex + 1} 页 · 步骤 ${frameIndex + 1}/${frameCount}${frameLabel ? ` · ${frameLabel}` : ''}`
        : undefined;
      return { slide, sourceSlideIndex, frameIndex, frameCount, label };
    });
  });
}
